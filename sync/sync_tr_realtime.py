"""
Persistent Trade Republic listener - keeps a websocket connection open and
triggers a fetch-and-write cycle on every push from TR's own subscriptions,
instead of waiting for the next 4h cron tick. See CLAUDE.md's "Trade
Republic real-time tracking" for the full design.

Deliberately built on the exact pytr client sync_tr.py already uses (same
cookie-based session, same auth/setup flow, same _fetch_and_write_once DB
logic) - not a new library, not a new auth path.

One listener per connection, and as of v2.3 a connection is not necessarily
the .env one. This module was written when TR_PHONE/TR_PIN were the only way
to reach Trade Republic, so it read them directly, looked its institution up
by name, and wrote the fixed `tr:cash` account id. v2.1 then added per-user
connections configured from Settings - and a user who did what that release
invited them to do, moving off .env entirely, silently lost real-time
updates: main.py starts this listener only when TR_PHONE is set, so removing
it stopped the listener with nothing to say so. Their portfolio went back to
moving once every four hours.

So `institution_id` is now a parameter throughout: None keeps the legacy
env-configured behaviour byte-identical, a real id drives one user's own
connection. Everything that differs between the two - credentials, the
account syncId shape, the SyncLog source, whose browser tabs get refreshed -
follows from that single argument.

Subscribes to cash and compactPortfolioByType - the topics confirmed
(against pytr's own pinned source) to push on real change - rather than
timelineTransactions itself, which sync_tr.py only ever uses as a one-shot
paginated fetch and isn't confirmed to be push-capable. A push on any
subscribed topic is treated as "something happened, go re-fetch the real
delta" - it triggers the same full _fetch_and_write_once() cycle the 4h
cron uses, not a hand-rolled diff of the pushed payload itself.
"""
import asyncio
import logging
import os
from dataclasses import dataclass, field

import psycopg2.extras

from db import (
    get_conn,
    get_institution_id,
    institution_owner_id,
    upsert_account,
    write_sync_log,
)
from internal_auth import auth_headers, internal_api_token
from sync_tr import (
    AuthRequiredError,
    _fetch_and_write_once,
    _get_api,
    _get_securities_accounts,
    _is_auth_error,
    fetch_tr_institution,
    resolve_ticker_id,
    ticker_price_cents,
    tr_sync_id,
)

log = logging.getLogger(__name__)

ENV_SOURCE = "trade_republic_realtime"
# Candidate topics, each kept only if Trade Republic actually answers it.
#
# It used to be a fixed ("neonPortfolio", "cash") plus "cryptoPortfolio", and
# TWO of those three are not topics at all: they appear nowhere in pytr's own
# vocabulary, and at the protocol version pytr connects with (31) TR answers
# `BAD_SUBSCRIPTION_TYPE: Unknown topic type: neonPortfolio.31`. That error
# arrives asynchronously as a TradeRepublicError, which killed the whole
# session, so the listener reconnected forever - the second way this feature
# was dead, found immediately after fixing the first.
#
# `cash` is the one confirmed-good topic and covers every real money movement:
# card payments, transfers, dividends and interest landing.
# `compactPortfolioByType` is what sync_tr.py's own working fetch path uses for
# positions, so it is known to be accepted at this protocol version.
#
# Tried rather than assumed, because TR has now demonstrably changed its topic
# vocabulary under us once. Whatever survives is what the listener runs on.
BASE_TOPICS = ({"type": "cash"},)

# A fetch cycle is a handful of API calls, so a topic that pushes on every
# price tick could turn this into a fetch storm. Nothing bounded that before.
# 30s is still "within seconds" for a wealth dashboard.
MIN_FETCH_INTERVAL_S = 30

# cash and compactPortfolioByType only push when money or a position moves, so
# prices - crypto above all - stood still between batch syncs. Each held
# instrument's ticker is subscribed too, on the exchange the batch prices it
# from, and a tick only rewrites that holding's price: batched, at most this
# often, and never a full fetch cycle.
PRICE_WRITE_INTERVAL_S = 30

INITIAL_BACKOFF_S = 5
MAX_BACKOFF_S = 300


def realtime_source(institution_id: str | None) -> str:
    """This listener's own SyncLog identity.

    Separate from the batch sync's source on purpose, and it always has been:
    a listener reconnects and drops far more often than a 4h cron runs, and
    sharing an identity would let those cycles churn the batch sync's
    failure-dedup state.

    "tr-realtime:<id>" is a sibling of the batch sync's "tr:<id>", not nested
    inside it - see db.py's _sync_log_owner for why a third segment would have
    filed every one of these rows under the instance owner instead of the
    person whose connection it is.
    """
    return f"tr-realtime:{institution_id}" if institution_id else ENV_SOURCE


def _app_call(path: str, timeout: int, payload: dict | None = None) -> None:
    """Best-effort POST to the Next.js app - a failure here must never abort
    the listener itself, same non-fatal-side-effect reasoning
    _sync_transactions() already applies to its own DB writes."""
    app_url = os.environ.get("APP_SERVICE_URL")
    if not app_url or not internal_api_token():
        return
    try:
        import requests
        requests.post(
            f"{app_url}{path}",
            headers=auth_headers(),
            json=payload,
            timeout=timeout,
        )
    except Exception as e:
        log.warning("TR realtime: failed to call %s: %s", path, e)


def _notify(owner_user_id: str | None) -> None:
    """Refresh the connection owner's open tabs (app/api/realtime/notify)."""
    _app_call("/api/realtime/notify", timeout=5, payload={"userId": owner_user_id} if owner_user_id else None)


def _notify_and_followup(owner_user_id: str | None) -> None:
    """Fans the SSE 'something changed' signal out to any open browser tabs
    (app/api/realtime/notify), then runs the same auto-categorize/alerts
    follow-up _run_all()'s own cron path already does after every sync -
    reused here so a real-time-detected transaction gets categorized and can
    trigger a custom alert rule immediately, not up to 4h later.

    The refresh is addressed to the connection's owner. Omitting it means the
    instance owner, which is correct for the .env connection and wrong for
    everyone else's - their dashboard would keep showing the previous figures
    while somebody else's tab refreshed for their trade.
    """
    _notify(owner_user_id)
    _app_call("/api/transactions/auto-categorize", timeout=30)
    _app_call("/api/alerts/check", timeout=30)


def _mark_auth_required_realtime(source: str, msg: str) -> None:
    try:
        conn = get_conn()
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        write_sync_log(cur, source, "auth_required", msg)
        conn.commit()
        cur.close()
        conn.close()
    except Exception as db_err:
        log.warning("TR realtime: failed to write auth_required to DB - %s", db_err)


def _credentials(institution_id: str | None) -> tuple[str, str, str]:
    """(phone, pin, display name) for whichever connection this listener drives."""
    if institution_id is None:
        return os.environ["TR_PHONE"], os.environ["TR_PIN"], "Trade Republic (.env)"
    inst = fetch_tr_institution(institution_id)
    if not inst:
        raise RuntimeError(f"Institution {institution_id} not found")
    if not inst["trPhone"] or not inst["trPin"]:
        raise RuntimeError(f"Institution {inst['name']} has no Trade Republic credentials configured")
    return inst["trPhone"], inst["trPin"], inst["name"]


def _resolve_db_institution(cur, institution_id: str | None) -> str:
    """The Institution row this listener writes accounts under.

    The env connection has no institution of its own, so it looks one up by
    name among the owner's - the same thing sync_tr.run() does. A per-user
    connection *is* an institution, so there is nothing to look up.
    """
    if institution_id:
        return institution_id
    resolved = get_institution_id(cur, "Trade Republic")
    if not resolved:
        raise RuntimeError("Institution 'Trade Republic' not found in DB.")
    return resolved


def _held_isins(cur, institution_id: str) -> list[str]:
    """The instruments held in this connection's Trade Republic accounts."""
    cur.execute(
        """
        SELECT DISTINCT h.ticker FROM "Holding" h JOIN "Account" a ON a.id = h."accountId"
        WHERE a."institutionId" = %s AND a."syncId" LIKE 'tr:%%'
        ORDER BY h.ticker
        """,
        (institution_id,),
    )
    return [row["ticker"] for row in cur.fetchall()]


def _write_live_prices(cur, institution_id: str, prices: dict[str, int]) -> int:
    """Store the latest ticked price of each instrument held through this
    connection. Returns how many holdings actually changed."""
    changed = 0
    for isin, price_cents in prices.items():
        cur.execute(
            """
            UPDATE "Holding" h SET "lastPriceCents" = %s, "updatedAt" = NOW()
            FROM "Account" a
            WHERE a.id = h."accountId" AND a."institutionId" = %s AND a."syncId" LIKE 'tr:%%'
              AND h.ticker = %s AND h."lastPriceCents" <> %s
            """,
            (price_cents, institution_id, isin, price_cents),
        )
        changed += cur.rowcount
    return changed


async def _ticker_topics(api, isins, label) -> list[dict]:
    """A ticker subscription per held instrument, on the batch's own exchange."""
    topics = []
    for isin in isins:
        try:
            ticker_id, _name = await resolve_ticker_id(api, isin)
        except Exception as e:
            log.warning("TR realtime [%s]: no ticker for %s - %s", label, isin, e)
            continue
        if ticker_id:
            topics.append({"type": "ticker", "id": ticker_id})
    return topics


async def _subscribe_surviving(api, candidates, label):
    """Subscribe to each candidate topic and keep the ones TR actually answers.

    A rejection arrives asynchronously, not from subscribe() itself: TR replies
    on the socket with an error frame that pytr turns into a TradeRepublicError
    carrying the offending subscription id. Draining one answer per candidate
    therefore both consumes the initial state (connecting is not a change, and
    treating it as one meant a full fetch per topic on every reconnect) and
    reveals which topics are real.

    Returns the accepted topic descriptions, for the log line.
    """
    from pytr.api import TradeRepublicError

    pending = {}
    for topic in candidates:
        pending[await api.subscribe(topic)] = topic

    accepted = []
    # A ticker can tick again before every other topic has answered once, so
    # this waits for the answers rather than counting messages (bounded).
    for _ in range(4 * len(pending)):
        if not pending:
            break
        try:
            sub_id, _sub, _payload = await api.recv()
        except TradeRepublicError as e:
            topic = pending.pop(e.subscription_id, None)
            # Not fatal on its own. Losing one topic costs some coverage;
            # losing the session costs all of it, which is what used to happen.
            log.warning(
                "TR realtime [%s]: topic %s refused by Trade Republic (%s) - continuing without it",
                label, topic, e.error,
            )
            continue
        if sub_id in pending:
            accepted.append(pending.pop(sub_id))

    return accepted


@dataclass
class _Session:
    """One open connection: who it belongs to, and how far it has got."""

    api: object
    conn: object
    cur: object
    scope_institution_id: str | None
    institution_id: str
    owner_user_id: str | None
    source: str
    label: str
    sec_accounts: dict
    has_crypto: bool
    cash_account_id: str
    known_tx_ids: set[str]
    last_fetch: float = 0.0
    last_price_write: float = 0.0
    ticked: dict[str, int] = field(default_factory=dict)


def _open_session(api, conn, cur, institution_id, source, label) -> _Session:
    """What the listener needs from the database and the account list before
    it subscribes to anything."""
    db_institution_id = _resolve_db_institution(cur, institution_id)
    owner_user_id = institution_owner_id(cur, db_institution_id)

    sec_accounts, has_crypto = _get_securities_accounts(api)
    api.save_websession()

    cash_account_id = upsert_account(
        cur,
        sync_id=tr_sync_id("cash", institution_id),
        name="Compte espèces",
        account_type="CHECKING",
        institution_id=db_institution_id,
    )
    cur.execute('SELECT "syncId" FROM "Transaction" WHERE "accountId" = %s', (cash_account_id,))
    known_tx_ids = {row["syncId"].split(":", 1)[1] for row in cur.fetchall() if row["syncId"]}
    return _Session(
        api=api, conn=conn, cur=cur,
        scope_institution_id=institution_id, institution_id=db_institution_id, owner_user_id=owner_user_id,
        source=source, label=label,
        sec_accounts=sec_accounts, has_crypto=has_crypto,
        cash_account_id=cash_account_id, known_tx_ids=known_tx_ids,
    )


async def _subscribe_session(session: _Session) -> None:
    isins = _held_isins(session.cur, session.institution_id)
    session.conn.commit()

    # Resolved before anything else is subscribed: each lookup reads its
    # own answer off the socket, which nothing else may be pushing to yet.
    tickers = await _ticker_topics(session.api, isins, session.label)

    candidates = [
        *BASE_TOPICS,
        *({"type": "compactPortfolioByType", "secAccNo": n} for ns in session.sec_accounts.values() for n in ns),
        *tickers,
    ]
    accepted = await _subscribe_surviving(session.api, candidates, session.label)
    if not accepted:
        raise RuntimeError("Trade Republic accepted none of the subscription topics")
    log.info("TR realtime [%s]: listening on %s", session.label, accepted)


async def _on_price_tick(session: _Session, ticker_id: str, payload, now: float) -> None:
    """Keep the latest price of each instrument, written at most once per
    PRICE_WRITE_INTERVAL_S."""
    price_cents = ticker_price_cents(payload)
    if price_cents:
        session.ticked[ticker_id.split(".", 1)[0]] = price_cents
    if not session.ticked or now - session.last_price_write < PRICE_WRITE_INTERVAL_S:
        return
    session.last_price_write = now
    changed = _write_live_prices(session.cur, session.institution_id, session.ticked)
    session.conn.commit()
    session.ticked = {}
    if changed:
        await asyncio.to_thread(_notify, session.owner_user_id)


async def _on_account_push(session: _Session, now: float) -> None:
    """Something moved: re-derive the real delta from the API. A topic that
    pushes constantly would otherwise mean a full fetch cycle each time, so
    this is bounded here rather than trusted to be quiet."""
    if now - session.last_fetch < MIN_FETCH_INTERVAL_S:
        return
    session.last_fetch = now

    summary, session.known_tx_ids = await _fetch_and_write_once(
        session.api, session.cur,
        institution_id=session.institution_id, sec_accounts=session.sec_accounts, has_crypto=session.has_crypto,
        cash_account_id=session.cash_account_id, known_tx_ids=session.known_tx_ids, source=session.source,
        scope_institution_id=session.scope_institution_id,
    )
    session.conn.commit()
    log.info("TR realtime [%s]: push processed - %s", session.label, summary)
    # Off the loop: these wait on the app, and the loop also serves the API.
    await asyncio.to_thread(_notify_and_followup, session.owner_user_id)


async def _handle_next_push(session: _Session) -> None:
    # ONE recv, not one per subscription.
    #
    # This used to run api._recv_subscription() concurrently for
    # each topic, which is three concurrent ws.recv() calls on a
    # single websocket - forbidden, and the connection raised
    # ConcurrencyError on the first iteration EVERY time. The
    # listener therefore connected, logged "listening on [...]",
    # died, backed off and reconnected, in a loop, without ever
    # processing a push. That shipped in v1.17 and went unnoticed
    # for four releases because the log line reads like success
    # and the tests faked _run_one_session wholesale.
    #
    # api.recv() is already the multiplexer: it owns the single
    # socket, dispatches by subscription id, and returns on both
    # the initial answer ("A") and every subsequent delta ("D") -
    # deltas being exactly the change pushes this exists for. Which
    # topic moved does not matter here, since any push means "go
    # re-derive the real delta from the API".
    _sub_id, subscription, payload = await session.api.recv()

    now = asyncio.get_event_loop().time()
    if (subscription or {}).get("type") == "ticker":
        await _on_price_tick(session, subscription["id"], payload, now)
    else:
        await _on_account_push(session, now)


async def _run_one_session(institution_id: str | None = None) -> None:
    """One connect→subscribe→listen cycle. Raises AuthRequiredError on a
    real session failure (caller stops retrying), any other exception on a
    transient disconnect (caller reconnects with backoff)."""
    source = realtime_source(institution_id)
    phone_no, pin, label = _credentials(institution_id)
    try:
        api = _get_api(phone_no, pin, interactive=False, scope_institution_id=institution_id)
    except AuthRequiredError:
        _mark_auth_required_realtime(source, "Session web absente - reconnecte depuis Paramètres")
        raise

    conn = get_conn()
    cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    try:
        session = _open_session(api, conn, cur, institution_id, source, label)
        await _subscribe_session(session)
        while True:
            try:
                await _handle_next_push(session)
            except Exception as e:
                if not _is_auth_error(e):
                    raise
                conn.commit()
                _mark_auth_required_realtime(
                    source, "Session expirée - reconnecte depuis Paramètres → Trade Republic"
                )
                raise AuthRequiredError(f"Trade Republic ({label}): session expired.") from e
    finally:
        cur.close()
        conn.close()


async def listen_forever(institution_id: str | None = None) -> None:
    """Reconnect-with-backoff wrapper - pytr has no built-in keepalive or
    auto-reconnect (confirmed against its own pinned source), so this loop
    owns that entirely. Runs for the lifetime of the sync process, launched
    from main.py's supervisor and cancelled on shutdown. Stops (does not keep
    retrying) once a real auth error is hit - the 4h cron keeps running
    independently either way, and a human needs to reconnect from Settings
    before this listener can come back.

    Returning rather than raising on auth failure is what lets the supervisor
    tell "this one is waiting for a human" apart from "this one crashed", so
    it can leave the first alone and restart the second.
    """
    backoff = INITIAL_BACKOFF_S
    while True:
        try:
            await _run_one_session(institution_id)
        except asyncio.CancelledError:
            log.info("TR realtime: listener cancelled, shutting down")
            raise
        except AuthRequiredError:
            log.warning("TR realtime: stopping until the session is re-established from Settings")
            return
        except Exception as e:
            log.warning("TR realtime: disconnected (%s), reconnecting in %ds", e, backoff)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, MAX_BACKOFF_S)
