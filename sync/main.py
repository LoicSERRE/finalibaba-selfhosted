"""
Sync service - FastAPI + APScheduler

Endpoints (internal Docker network only, not exposed externally):
  POST /sync/lcl            → trigger LCL sync
  POST /sync/trade-republic → trigger Trade Republic sync
  POST /sync/institution/{id} → trigger Woob sync for a specific institution
  GET  /woob/modules        → list every Woob module capable of bank sync
  GET  /woob/modules/{m}/fields → the config fields that module declares
  GET  /status              → last sync logs per source

Cron: every 4 hours
"""
import logging
import os
import threading
from contextlib import asynccontextmanager, suppress

import psycopg2
import psycopg2.extras
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from redaction import RedactingFormatter

_handler = logging.StreamHandler()
_handler.setFormatter(RedactingFormatter("%(asctime)s [%(levelname)s] %(name)s - %(message)s"))
logging.basicConfig(level=logging.INFO, handlers=[_handler])
log = logging.getLogger(__name__)

import woob_config
from crypto_at_rest import decrypt_institution_row
from internal_auth import auth_headers, internal_api_token, is_authorized
from sync_activity import is_running, running, tracked
from workers import executor

scheduler = AsyncIOScheduler()

_lcl_lock = threading.Lock()
_tr_lock = threading.Lock()


# ── Sync runners ──────────────────────────────────────────────────────────────

@tracked("lcl")
def _run_lcl():
    if not os.environ.get("LCL_LOGIN"):
        log.info("LCL_LOGIN not set - LCL sync disabled")
        return
    if not _lcl_lock.acquire(blocking=False):
        log.info("LCL sync already in progress - skipped")
        return
    try:
        import sync_lcl
        result = sync_lcl.run()
        log.info("LCL sync done: %s", result)
    except Exception:
        # Broad on purpose - this is a scheduled background job, an unhandled
        # exception here must not kill the scheduler thread. log.exception
        # captures the traceback (bare log.error(..., e) previously logged
        # only str(e), losing exactly the info needed to tell "woob module
        # broke" from "DB unreachable" from "actual code bug" in `docker
        # compose logs`).
        log.exception("LCL sync failed")
    finally:
        _lcl_lock.release()


@tracked("trade_republic")
def _run_tr():
    if not os.environ.get("TR_PHONE"):
        log.info("TR_PHONE not set - Trade Republic sync disabled")
        return
    if not _tr_lock.acquire(blocking=False):
        log.info("TR sync already in progress - skipped")
        return
    try:
        import sync_tr
        result = sync_tr.run()
        log.info("TR sync done: %s", result)
    except Exception:
        log.exception("TR sync failed")
    finally:
        _tr_lock.release()


def _keepalive_tr():
    if not os.environ.get("TR_PHONE"):
        return
    try:
        import sync_tr
        sync_tr.keepalive()
    except Exception:
        log.warning("TR keepalive failed", exc_info=True)


def _notify_owner(institution_id: str) -> None:
    """Tell the app to refresh the open tabs of whoever owns this institution.

    Live refresh used to reach the instance owner only, because the sole
    caller of /api/realtime/notify was sync_tr_realtime.py, which follows the
    .env connection. A member's own sync finished with their dashboard still
    showing the previous figures until they reloaded by hand - not a coupling,
    the bus has always been keyed by user, but the feature stopped at the
    owner.

    Best-effort throughout: a refresh that does not arrive costs a manual
    reload, and must never turn a successful sync into a failed one.
    """
    app_url = os.environ.get("APP_SERVICE_URL")
    token = internal_api_token()
    if not app_url or not token:
        return
    try:
        import psycopg2.extras
        import requests

        from db import get_conn, institution_owner_id
        conn = get_conn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        owner_id = institution_owner_id(cur, institution_id)
        cur.close()
        conn.close()
        if not owner_id:
            return
        requests.post(
            f"{app_url}/api/realtime/notify",
            headers=auth_headers(),
            json={"userId": owner_id},
            timeout=5,
        )
    except Exception as e:
        log.warning("realtime notify failed for institution %s: %s", institution_id, e)


@tracked(lambda inst_id, *_rest: f"woob:{inst_id}")
def _run_woob_institution(inst_id: str, inst_name: str, module: str, login, password, extra=None):
    try:
        import sync_woob
        result = sync_woob.run(inst_id, inst_name, module, login, password, extra)
        log.info("Woob sync done for %s: %s", inst_name, result)
        _notify_owner(inst_id)
    except sync_woob.AuthRequiredError:
        pass  # already written to SyncLog inside sync_woob.run()
    except sync_woob.UnsupportedBankError:
        # The bank cannot be driven at all (captcha, browser redirect, an
        # action to perform on the bank's own site). Already written to
        # SyncLog with a message the user can read - re-raising would only
        # add a traceback to the container logs for something that is not a
        # crash and will not be different in four hours.
        pass
    except Exception as e:
        log.exception("Woob sync failed for %s", inst_name)
        # Write to SyncLog so the UI shows the error (sync_woob.run() may not have caught it)
        try:
            import psycopg2.extras

            from db import get_conn, write_sync_log
            conn = get_conn()
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            write_sync_log(cur, f"woob:{inst_id}", "error", str(e)[:300])
            conn.commit()
            cur.close()
            conn.close()
        except psycopg2.Error:
            # Distinct from the outer except: this specifically means "we
            # couldn't even write the failure to the DB" (connection down,
            # schema drift) - worth telling apart from the sync failure
            # itself in the logs.
            log.exception("Failed to write sync log for %s (DB error)", inst_name)
        except Exception:
            log.exception("Failed to write sync log for %s", inst_name)


def _run_all_woob():
    from db import get_conn, get_woob_institutions
    try:
        conn = get_conn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        institutions = get_woob_institutions(cur)
        cur.close()
        conn.close()
    except psycopg2.Error:
        log.exception("Failed to fetch Woob institutions (DB error)")
        return
    except Exception:
        log.exception("Failed to fetch Woob institutions")
        return
    for inst in institutions:
        _run_woob_institution(inst["id"], inst["name"], *woob_config.credentials(inst))


def _run_all_tr_institutions():
    """Sync every UI-configured Trade Republic institution.

    Runs alongside the env-configured TR sync rather than replacing it: the
    two are independent connections, and an instance can legitimately have
    both (the owner's from .env, a family member's from the UI).
    """
    from db import get_conn, get_tr_institutions
    try:
        conn = get_conn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        institutions = get_tr_institutions(cur)
        cur.close()
        conn.close()
    except psycopg2.Error:
        log.exception("Failed to fetch Trade Republic institutions (DB error)")
        return
    except Exception:
        log.exception("Failed to fetch Trade Republic institutions")
        return
    for inst in institutions:
        _run_tr_institution(inst["id"])


def _check_alerts():
    # Scoped to this automatic 4h job only, not on-demand "Sync now" clicks -
    # a manual sync's failure is already visible right there in the UI to
    # whoever just clicked it; a push notification adds value for the
    # unattended background job specifically. See CLAUDE.md's "Alerts &
    # webhooks" for the full design (net worth threshold / loan nearly paid
    # off / sync failures, all evaluated app-side to reuse its net-worth and
    # loan math instead of re-implementing it here).
    app_url = os.environ.get("APP_SERVICE_URL")
    token = internal_api_token()
    if not app_url or not token:
        log.info("APP_SERVICE_URL or NEXTAUTH_SECRET not set - alert check skipped")
        return
    try:
        import requests
        resp = requests.post(
            f"{app_url}/api/alerts/check",
            headers=auth_headers(),
            timeout=30,
        )
        resp.raise_for_status()
        log.info("Alert check done: %s", resp.json())
    except Exception:
        # Broad on purpose, same reasoning as every other scheduled-job
        # catch-all in this file - and never let this look like the sync
        # itself failed, it runs after that work is already done and logged.
        log.exception("Alert check failed")


def _auto_categorize():
    # Called BEFORE _check_alerts, so a transaction categorised here can make
    # a BUDGET_OVERRUN rule fire in the same cycle rather than one behind.
    app_url = os.environ.get("APP_SERVICE_URL")
    token = internal_api_token()
    if not app_url or not token:
        log.info("APP_SERVICE_URL or NEXTAUTH_SECRET not set - auto-categorize skipped")
        return
    try:
        import requests
        resp = requests.post(
            f"{app_url}/api/transactions/auto-categorize",
            headers=auth_headers(),
            timeout=30,
        )
        resp.raise_for_status()
        log.info("Auto-categorize done: %s", resp.json())
    except Exception:
        log.exception("Auto-categorize failed")


def _snapshot_investment_balances():
    # Investment HistoricalBalance rows are event-driven, so a rarely-edited
    # position's chart stayed on "not enough data" forever. Records today's
    # ALREADY-KNOWN valuation more often; fetches no new prices.
    app_url = os.environ.get("APP_SERVICE_URL")
    token = internal_api_token()
    if not app_url or not token:
        log.info("APP_SERVICE_URL or NEXTAUTH_SECRET not set - investment balance snapshot skipped")
        return
    try:
        import requests
        resp = requests.post(
            f"{app_url}/api/investments/snapshot-balances",
            headers=auth_headers(),
            timeout=30,
        )
        resp.raise_for_status()
        log.info("Investment balance snapshot done: %s", resp.json())
    except Exception:
        log.exception("Investment balance snapshot failed")


# Real-time listener supervision lives in realtime_supervisor.py - it belongs
# beside sync_tr_realtime.py, which owns a single listener.
from realtime_supervisor import (
    _realtime_supervisor,
    _shutdown_realtime_listeners,
    listener_states,
    realtime_enabled,
    resume_realtime,
)


@tracked("woob-sources")
def _run_woob_sources():
    """LCL + every user-configured Woob institution, plus the categorize/
    alert follow-up so a freshly-synced transaction gets processed within
    this cadence instead of waiting for the next full sync. Split out from
    _run_all() into its own, more frequent job (v1.17) - LCL/Woob are pure
    screen-scraping with no official push/webhook mechanism to tap into
    (see CLAUDE.md's "Trade Republic real-time tracking" for the scoping
    that established this - a shorter poll interval is the realistic
    freshness ceiling for these sources, not true real-time). Deliberately
    excludes GoCardless-synced accounts (that sync path lives entirely in
    the Next.js app, never in this service) and Trade Republic (its own
    optional real-time listener, plus the less-frequent full sync below as
    a fallback, already cover it)."""
    log.info("=== Woob-source sync started ===")
    _run_lcl()
    _run_all_woob()
    _auto_categorize()
    _check_alerts()
    log.info("=== Woob-source sync done ===")


@tracked("all")
def _run_all():
    """Full sync - Trade Republic (batch fallback, on top of its own
    optional real-time listener) + investment balance snapshots, plus the
    same categorize/alert follow-up as a safety net for anything the more
    frequent Woob-source job above didn't already cover. LCL/Woob moved to
    _run_woob_sources as of v1.17 - not duplicated here."""
    log.info("=== Full sync started ===")
    _run_tr()
    # UI-configured Trade Republic connections (v2.1), one per user. Same
    # cadence as the env one above rather than the 30-min Woob job: TR is a
    # real API, so the anti-automation caution that set that interval does not
    # apply, and each user's own real-time listener is not affected either way.
    _run_all_tr_institutions()
    _snapshot_investment_balances()
    _auto_categorize()
    _check_alerts()
    log.info("=== Full sync done ===")


# ── FastAPI ───────────────────────────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Woob-source sync (LCL + user-configured Woob institutions) every 30
    # min - the realistic freshness ceiling for screen-scraped banks with no
    # push/webhook mechanism (see CLAUDE.md's "Trade Republic real-time
    # tracking"). A real, disclosed tradeoff, not a free win: more frequent
    # scraping raises the risk of a bank's own anti-automation detection
    # flagging the account - 30 min was picked as a middle ground (8x
    # fresher than the old 4h cadence) after weighing that directly.
    scheduler.add_job(_run_woob_sources, "interval", minutes=30, id="woob_sync")
    # Full sync (Trade Republic batch fallback + investment snapshots)
    # every 4 hours: 00:00, 04:00, 08:00, 12:00, 16:00, 20:00
    scheduler.add_job(_run_all, "cron", hour="*/4", minute=0, id="auto_sync")
    # TR session keepalive every 90 min - observed TTL is ~2h, so 90min gives a 30min buffer.
    scheduler.add_job(_keepalive_tr, "interval", minutes=90, id="tr_keepalive")
    scheduler.start()
    log.info("Scheduler started - Woob-source sync every 30min, full sync every 4h, TR keepalive every 90min")

    # Credentials earlier versions copied in clear to Woob's backends file, on
    # the persistent woob_session volume. Nothing writes them there any more
    # (woob_config.py), so the ones already there are removed at every start -
    # a no-op once done.
    try:
        purged = woob_config.purge_legacy_backends()
        if purged:
            log.info("Removed %d institution section(s) from Woob's backends file", purged)
    except OSError:
        log.exception("Could not clean Woob's backends file")

    # Immediate keepalive on startup: if the container restarts when the session
    # was close to expiry (3h TTL), the next scheduled keepalive (≤2h away) would
    # arrive too late. Refresh at boot to reset the TTL clock.
    import asyncio
    loop = asyncio.get_event_loop()
    loop.run_in_executor(executor, _keepalive_tr)

    # Opt-in, and the one long-lived pattern in this file - every other sync
    # path is a bounded executor job. Gated on the FLAG ALONE: it used to also
    # require TR_PHONE, so moving off .env ended real-time for good.
    supervisor_task = None
    if realtime_enabled():
        supervisor_task = asyncio.create_task(_realtime_supervisor())
        log.info("Trade Republic real-time supervisor started")
    else:
        log.info("TR_REALTIME_ENABLED is not 'true' - real-time listeners disabled")

    yield
    scheduler.shutdown()
    if supervisor_task:
        supervisor_task.cancel()
        with suppress(asyncio.CancelledError):
            await supervisor_task
    await _shutdown_realtime_listeners()


app = FastAPI(lifespan=lifespan)


@app.middleware("http")
async def require_internal_token(request: Request, call_next):
    # Every route but the container healthcheck: before this, anything on the
    # Docker network could start any user's bank sync or answer their pending
    # 2FA step. The app sends the token from lib/services/internal-auth.ts.
    if request.url.path != "/health" and not is_authorized(request.headers.get("authorization")):
        return JSONResponse({"error": "unauthorized"}, status_code=401)
    return await call_next(request)


@app.post("/sync/lcl")
async def trigger_lcl():
    import asyncio
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(executor, _run_lcl)
    return {"status": "ok", "source": "lcl"}


@app.post("/sync/trade-republic")
async def trigger_tr():
    import asyncio
    loop = asyncio.get_event_loop()
    await loop.run_in_executor(executor, _run_tr)
    return {"status": "ok", "source": "trade_republic"}


@app.post("/sync/trade-republic/async")
async def trigger_tr_async():
    """Fire-and-forget - returns immediately, sync runs in the background."""
    import asyncio
    loop = asyncio.get_event_loop()
    loop.run_in_executor(executor, _run_tr)
    return {"status": "started", "source": "trade_republic"}


@app.post("/sync/lcl/async")
async def trigger_lcl_async():
    """Fire-and-forget - returns immediately, sync runs in the background."""
    import asyncio
    loop = asyncio.get_event_loop()
    loop.run_in_executor(executor, _run_lcl)
    return {"status": "started", "source": "lcl"}


@app.post("/sync/all/async")
async def trigger_all_async():
    """Fire-and-forget - the full sync (_run_all) in the background.

    Refuses to queue a second one while the first still runs: the app calls
    this on page load, and nothing used to stop each load stacking another
    full sync behind the one in progress.
    """
    import asyncio
    if is_running("all"):
        return {"status": "already_running"}
    loop = asyncio.get_event_loop()
    loop.run_in_executor(executor, _run_all)
    return {"status": "started"}


@app.get("/sync/running")
async def get_running_syncs():
    """The sync jobs running in this process right now (see sync_activity).

    What the app's "sync in progress" badge shows from - it used to infer it
    from SyncLog rows appearing, which a sync that writes none never does.
    """
    return {"running": running()}


@app.get("/realtime/status")
async def get_realtime_status():
    """Which Trade Republic connections currently hold a live websocket.

    Exists because "is real-time actually on?" had no answer short of reading
    container logs - and the answer was silently "no" for anyone who moved off
    the .env connection. Settings renders this next to each connection, so a
    portfolio that is not updating says why instead of just sitting still.
    """
    return listener_states()


@app.get("/status")
async def get_status():
    try:
        conn = psycopg2.connect(os.environ["DATABASE_URL"])
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute(
            """
            SELECT DISTINCT ON (source) source, status, message, "createdAt"
            FROM "SyncLog"
            ORDER BY source, "createdAt" DESC
            """
        )
        rows = cur.fetchall()
        cur.close()
        conn.close()
        return {row["source"]: {"status": row["status"], "message": row["message"], "at": row["createdAt"].isoformat()} for row in rows}
    except psycopg2.Error:
        log.exception("Failed to fetch sync status (DB error)")
        return JSONResponse({"error": "Database error - check service logs"}, status_code=500)
    except Exception:
        # Still a catch-all - a FastAPI route must always return a response,
        # never let an unexpected exception bubble up and 500 with no body.
        # Kept separate from psycopg2.Error above so "DB error" in the log
        # actually means the DB, not e.g. a malformed row shape.
        log.exception("Failed to fetch sync status")
        return JSONResponse({"error": "Internal error - check service logs"}, status_code=500)


@app.post("/sync/lcl/setup/start")
async def lcl_setup_start():
    import asyncio

    import setup_lcl
    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(executor, setup_lcl.start_setup)
        return result
    except Exception:
        log.exception("LCL setup/start failed")
        return JSONResponse({"error": "LCL setup failed - check service logs"}, status_code=500)


@app.post("/sync/lcl/setup/complete")
async def lcl_setup_complete():
    import asyncio

    import setup_lcl
    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(executor, setup_lcl.complete_setup)
        return result
    except Exception:
        log.exception("LCL setup/complete failed")
        return JSONResponse({"error": "LCL setup failed - check service logs"}, status_code=500)


@app.post("/sync/trade-republic/setup/start")
async def tr_setup_start():
    import asyncio

    import setup_tr
    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(executor, setup_tr.start_setup)
        return result
    except Exception:
        log.exception("TR setup/start failed")
        return JSONResponse({"error": "TR setup failed - check service logs"}, status_code=500)


@app.post("/sync/trade-republic/setup/complete")
async def tr_setup_complete(request: Request):
    body = await request.json()
    # None when the login is approved in the app rather than with a code.
    code = (body.get("code") or "").strip() or None
    import asyncio

    import setup_tr
    loop = asyncio.get_event_loop()
    try:
        await loop.run_in_executor(executor, setup_tr.complete_setup, code)
        # A live session again, which is the one thing a stopped listener was
        # waiting for. Without this it stays down until the container restarts.
        resume_realtime(None)
        return {"status": "ok"}
    except Exception:
        log.exception("TR setup/complete failed")
        return JSONResponse({"error": "TR setup failed - check service logs"}, status_code=500)


def _institution_provider(institution_id: str) -> str | None:
    """Which sync backend an institution is configured for: "tr", "woob", or
    None if neither.

    An institution carries at most one, enforced in lib/actions/institutions.ts
    rather than by the schema - the same convention the woob* columns already
    followed before Trade Republic joined them. Checked here so the three
    routes below dispatch identically instead of each re-deriving it.
    """
    import psycopg2.extras

    from db import get_conn

    conn = get_conn()
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    cur.execute(
        'SELECT "woobModule", "trPhone" FROM "Institution" WHERE id = %s',
        (institution_id,),
    )
    row = decrypt_institution_row(cur.fetchone())
    cur.close()
    conn.close()
    if not row:
        return None
    if row["trPhone"]:
        return "tr"
    if row["woobModule"]:
        return "woob"
    return None


@tracked(lambda inst_id: f"tr:{inst_id}")
def _run_tr_institution(inst_id: str):
    """Sync one UI-configured Trade Republic institution, mirroring
    _run_woob_institution's own error handling: an auth failure has already
    written its own SyncLog row inside sync_tr, anything else is written here
    so the UI shows something rather than failing silently."""
    try:
        import sync_tr
        result = sync_tr.run_institution(inst_id)
        log.info("TR sync done for institution %s: %s", inst_id, result)
        _notify_owner(inst_id)
    except Exception as e:
        import sync_tr
        if isinstance(e, sync_tr.AuthRequiredError):
            return  # already written to SyncLog by run_institution
        log.exception("TR sync failed for institution %s", inst_id)
        try:
            import psycopg2.extras

            from db import get_conn, write_sync_log
            conn = get_conn()
            cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
            write_sync_log(cur, f"tr:{inst_id}", "error", str(e)[:300])
            conn.commit()
            cur.close()
            conn.close()
        except Exception:
            log.exception("TR sync: failed to write the error to SyncLog")


# Fixed and generic on purpose: the branches below catch anything never
# translated into a SetupError, so the real exception could carry a connection
# string or library internals. Detail goes to the service logs. CodeQL flagged
# the previous str(e) as information exposure.
SETUP_FAILURE_MESSAGE = "Échec de la configuration - vérifie les logs du service sync"


def _setup_failure_response(context: str, institution_id: str) -> JSONResponse:
    """Log the real failure, return the generic message. See above."""
    log.exception("%s failed for institution %s", context, institution_id)
    return JSONResponse({"error": SETUP_FAILURE_MESSAGE}, status_code=500)


@app.post("/sync/institution/{institution_id}/setup/start")
async def institution_setup_start(institution_id: str):
    import asyncio

    import setup_tr_institution
    import setup_woob
    loop = asyncio.get_event_loop()
    provider = _institution_provider(institution_id)
    module = setup_tr_institution if provider == "tr" else setup_woob
    try:
        result = await loop.run_in_executor(executor, module.start_setup, institution_id)
        return result
    except setup_tr_institution.SetupError as e:
        # Same reasoning as the setup_woob.SetupError branch below: this
        # message was written for the user at raise time, not derived from a
        # library exception.
        log.exception("TR setup/start failed for institution %s", institution_id)
        return JSONResponse({"error": e.user_message[:300]}, status_code=500)
    except setup_woob.SetupError as e:
        # e.user_message was written by setup_woob.py itself at raise time
        # ("Institution introuvable", "Code manquant"...) - never derived
        # from str(exception)/.args of whatever actually failed, so this
        # isn't the same "exception text reaches a client" pattern CodeQL
        # flags below. See SetupError's own docstring in setup_woob.py.
        log.exception("Woob setup/start failed for institution %s", institution_id)
        return JSONResponse({"error": e.user_message[:300]}, status_code=500)
    except Exception:
        # Anything not translated into a SetupError above - see
        # _setup_failure_response.
        return _setup_failure_response("Woob setup/start", institution_id)


@app.post("/sync/institution/{institution_id}/setup/complete")
async def institution_setup_complete(institution_id: str, request: Request):
    body = await request.json()
    code = (body.get("code") or "").strip() or None
    import asyncio

    import setup_tr_institution
    import setup_woob
    loop = asyncio.get_event_loop()
    provider = _institution_provider(institution_id)
    if provider == "tr":
        try:
            result = await loop.run_in_executor(
                executor, setup_tr_institution.complete_setup, institution_id, code
            )
            # See tr_setup_complete above: reconnecting is the only signal this
            # process gets that a listener stopped on a dead session is worth
            # starting again.
            resume_realtime(institution_id)
            return result
        except setup_tr_institution.SetupError as e:
            log.exception("TR setup/complete failed for institution %s", institution_id)
            return JSONResponse({"error": e.user_message[:300]}, status_code=500)
        except Exception:
            return _setup_failure_response("TR setup/complete", institution_id)
    try:
        result = await loop.run_in_executor(executor, setup_woob.complete_setup, institution_id, code)
        return result
    except setup_woob.SetupError as e:
        # See institution_setup_start above - e.user_message is one of
        # setup_woob.py's own deliberately-written strings, not exception
        # text.
        log.exception("Woob setup/complete failed for institution %s", institution_id)
        return JSONResponse({"error": e.user_message[:300]}, status_code=500)
    except Exception:
        return _setup_failure_response("Woob setup/complete", institution_id)


def _institution_job(institution_id: str):
    """The (callable, args, activity key) that syncs one institution, or a
    JSONResponse explaining why it cannot. Shared by the blocking and the
    fire-and-forget trigger below."""
    import psycopg2.extras

    from db import get_conn

    try:
        conn = get_conn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        cur.execute(
            'SELECT id, name, "woobModule", "woobLogin", "woobPassword", "woobConfig", "trPhone" '
            'FROM "Institution" WHERE id = %s',
            (institution_id,),
        )
        inst = decrypt_institution_row(cur.fetchone())
        cur.close()
        conn.close()
    except psycopg2.Error:
        log.exception("Failed to fetch institution %s (DB error)", institution_id)
        return JSONResponse({"error": "Database error - check service logs"}, status_code=500)
    except Exception:
        log.exception("Failed to fetch institution %s", institution_id)
        return JSONResponse({"error": "Internal error - check service logs"}, status_code=500)

    if not inst:
        return JSONResponse({"error": "Institution not found"}, status_code=404)

    # Trade Republic first: an institution carries one provider or the other,
    # never both, so this order only decides which error a misconfigured row
    # gets - not which sync a valid one runs.
    if inst["trPhone"]:
        return _run_tr_institution, (inst["id"],), f"tr:{inst['id']}", inst["name"]

    if not inst["woobModule"]:
        return JSONResponse(
            {"error": "No sync backend configured for this institution"}, status_code=400
        )

    args = (inst["id"], inst["name"], *woob_config.credentials(inst))
    return _run_woob_institution, args, f"woob:{inst['id']}", inst["name"]


@app.post("/sync/institution/{institution_id}")
async def trigger_institution_sync(institution_id: str):
    """Sync one institution (identified by DB id) and wait for it to finish."""
    import asyncio

    job = _institution_job(institution_id)
    if isinstance(job, JSONResponse):
        return job
    fn, args, _key, name = job
    await asyncio.get_event_loop().run_in_executor(executor, fn, *args)
    return {"status": "ok", "institution": name}


@app.post("/sync/institution/{institution_id}/async")
async def trigger_institution_sync_async(institution_id: str):
    """Fire-and-forget version, for the sync the app starts on page load.

    The blocking route above holds the request for the whole bank sync, and
    Next runs one tab's Server Actions one after another - so a page load
    waiting on it held up everything else that tab asked the server for.
    """
    import asyncio

    job = _institution_job(institution_id)
    if isinstance(job, JSONResponse):
        return job
    fn, args, key, name = job
    if is_running(key):
        return {"status": "already_running", "institution": name}
    asyncio.get_event_loop().run_in_executor(executor, fn, *args)
    return {"status": "started", "institution": name}


@app.get("/woob/modules")
async def list_woob_bank_modules():
    """Every Woob module capable of bank sync (CapBank), from the local
    repository index - entrypoint.sh already runs `woob config update` on
    every container start, so this doesn't need to hit the network itself.
    Powers the module dropdown in Settings -> "Configurer Woob" - see
    CLAUDE.md's "Sync service" section for why this replaced a hardcoded
    17-bank list."""
    import asyncio

    def _list_modules():
        from woob.core import Woob
        w = Woob()
        modules = w.repositories.get_all_modules_info()
        return sorted(
            (
                {"module": name, "label": info.description or name}
                for name, info in modules.items()
                if "CapBank" in [str(c) for c in info.capabilities]
            ),
            key=lambda m: m["label"].lower(),
        )

    loop = asyncio.get_event_loop()
    try:
        modules = await loop.run_in_executor(executor, _list_modules)
        return {"modules": modules}
    except Exception:
        log.exception("Failed to list Woob bank modules")
        return JSONResponse({"error": "Failed to list modules - check service logs"}, status_code=500)


@app.get("/woob/modules/{module}/fields")
async def woob_module_fields(module: str):
    """The fields a person fills in to connect through this module, read from
    the module's own CONFIG - see woob_config.py for why it is not a list kept
    here (issue #135). Returns labels, kinds, choices and defaults; never a
    stored value. Only CapBank modules are described: this loads the module's
    code, and nothing else is offered in the picker."""
    import asyncio

    if not woob_config.is_valid_module_name(module):
        return JSONResponse({"error": "unknown_module"}, status_code=404)

    def _describe():
        from woob.core import Woob
        from woob.exceptions import ModuleLoadError

        w = Woob()
        info = w.repositories.get_module_info(module)
        if info is None or "CapBank" not in [str(c) for c in info.capabilities]:
            return None
        try:
            loaded = w.load_or_install_module(module)
        except ModuleLoadError:
            log.warning("Woob module %s cannot be loaded - no fields to describe", module)
            return "unavailable"
        return woob_config.describe_fields(loaded.klass.CONFIG)

    try:
        fields = await asyncio.get_event_loop().run_in_executor(executor, _describe)
    except Exception:
        log.exception("Failed to describe Woob module %s", module)
        return JSONResponse({"error": "Failed to describe module - check service logs"}, status_code=500)
    if fields is None:
        return JSONResponse({"error": "unknown_module"}, status_code=404)
    if fields == "unavailable":
        return JSONResponse({"error": "module_unavailable"}, status_code=422)
    return {"module": module, "fields": fields}


@app.get("/health")
async def health():
    return {"ok": True}


if __name__ == "__main__":
    import uvicorn
    # 0.0.0.0 is required, not an oversight: 127.0.0.1 would be unreachable
    # from the app container on the same Docker network, which is this
    # service's whole purpose. The boundary is that port 8000 is never
    # published to the host - see SECURITY.md.
    uvicorn.run(app, host="0.0.0.0", port=8000, log_level="info")  # NOSONAR
