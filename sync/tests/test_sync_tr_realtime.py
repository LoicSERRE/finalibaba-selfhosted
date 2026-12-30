"""Unit tests for sync_tr_realtime.py's own control flow - reconnect-with-
backoff and the auth-error-vs-transient-error branch of listen_forever().

_run_one_session() itself (a real DB connection + a real TR websocket
session) is intentionally not covered here - same "test our own logic, not
a mocked broker" reasoning test_sync_tr.py's own module docstring already
states. Only listen_forever()'s reaction to what _run_one_session() raises
is tested, by faking that one direct dependency - the same shape as
test_sync_tr.py's own _FlakyApi retry tests fake pytr's client one level
lower.
"""

import asyncio

import pytest

import sync_tr
import sync_tr_realtime
from sync_tr import AuthRequiredError


def test_listen_forever_stops_without_retrying_on_auth_required(monkeypatch):
    calls = []

    async def fake_run_one_session(institution_id=None):
        calls.append(1)
        raise AuthRequiredError("session expired")

    monkeypatch.setattr(sync_tr_realtime, "_run_one_session", fake_run_one_session)
    monkeypatch.setattr(sync_tr_realtime, "_mark_auth_required_realtime", lambda source, msg: None)

    asyncio.run(sync_tr_realtime.listen_forever())

    assert calls == [1]  # never retries after a real auth error


def test_listen_forever_reconnects_with_exponential_backoff(monkeypatch):
    calls = []
    sleeps = []

    async def fake_run_one_session(institution_id=None):
        calls.append(1)
        if len(calls) < 3:
            raise ConnectionError("dropped")
        raise AuthRequiredError("stop the test deterministically")

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr(sync_tr_realtime, "_run_one_session", fake_run_one_session)
    monkeypatch.setattr(sync_tr_realtime, "_mark_auth_required_realtime", lambda source, msg: None)
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(sync_tr_realtime, "INITIAL_BACKOFF_S", 5)
    monkeypatch.setattr(sync_tr_realtime, "MAX_BACKOFF_S", 300)

    asyncio.run(sync_tr_realtime.listen_forever())

    assert calls == [1, 1, 1]
    assert sleeps == [5, 10]  # doubles after each transient failure


def test_listen_forever_caps_backoff_at_max(monkeypatch):
    calls = []
    sleeps = []

    async def fake_run_one_session(institution_id=None):
        calls.append(1)
        if len(calls) < 6:
            raise ConnectionError("dropped")
        raise AuthRequiredError("stop the test deterministically")

    async def fake_sleep(seconds):
        sleeps.append(seconds)

    monkeypatch.setattr(sync_tr_realtime, "_run_one_session", fake_run_one_session)
    monkeypatch.setattr(sync_tr_realtime, "_mark_auth_required_realtime", lambda source, msg: None)
    monkeypatch.setattr(asyncio, "sleep", fake_sleep)
    monkeypatch.setattr(sync_tr_realtime, "INITIAL_BACKOFF_S", 5)
    monkeypatch.setattr(sync_tr_realtime, "MAX_BACKOFF_S", 30)

    asyncio.run(sync_tr_realtime.listen_forever())

    assert sleeps == [5, 10, 20, 30, 30]  # 20*2=40 would exceed MAX_BACKOFF_S=30, so it caps


def test_listen_forever_propagates_cancellation(monkeypatch):
    async def fake_run_one_session(institution_id=None):
        raise asyncio.CancelledError()

    monkeypatch.setattr(sync_tr_realtime, "_run_one_session", fake_run_one_session)

    try:
        asyncio.run(sync_tr_realtime.listen_forever())
        raise AssertionError("expected CancelledError to propagate, not be swallowed")
    except asyncio.CancelledError:
        pass


# ── Per-connection listeners (v2.3) ───────────────────────────────────────────
#
# The listener was hardcoded to the .env connection, and main.py only started
# it when TR_PHONE was set. A user who moved off .env to the per-user
# connections v2.1 introduced therefore lost real-time silently: no error, no
# log, just a portfolio that went back to updating every four hours.


def test_realtime_source_is_the_env_one_when_there_is_no_institution():
    assert sync_tr_realtime.realtime_source(None) == "trade_republic_realtime"


def test_realtime_source_is_per_institution_otherwise():
    assert sync_tr_realtime.realtime_source("inst-1") == "tr-realtime:inst-1"


def test_realtime_source_is_a_sibling_of_the_batch_source_not_a_child():
    # db.py's _sync_log_owner reads the segment after the prefix as an
    # institution id and refuses anything with a further colon, so a nested
    # "tr:<id>:realtime" would have filed every listener row under the instance
    # owner instead of the person whose connection it is.
    from db import _sync_log_owner

    source = sync_tr_realtime.realtime_source("inst-1")
    assert source != "tr:inst-1:realtime"

    seen = {}

    class FakeCur:
        def execute(self, sql, params):
            seen["institution_id"] = params[0]

        def fetchone(self):
            return {"userId": "user-member"}

    assert _sync_log_owner(FakeCur(), source) == "user-member"
    assert seen["institution_id"] == "inst-1"


def test_a_nested_realtime_source_would_have_been_attributed_to_the_owner():
    # The shape that was NOT chosen, kept as a test so the reason survives.
    from db import _sync_log_owner

    class ExplodingCur:
        def execute(self, *_):
            raise AssertionError("should not have looked up an institution")

    assert _sync_log_owner(ExplodingCur(), "tr:inst-1:realtime") is None


def test_listen_forever_passes_the_institution_through(monkeypatch):
    seen = []

    async def fake_run_one_session(institution_id=None):
        seen.append(institution_id)
        raise AuthRequiredError("stop")

    monkeypatch.setattr(sync_tr_realtime, "_run_one_session", fake_run_one_session)
    monkeypatch.setattr(sync_tr_realtime, "_mark_auth_required_realtime", lambda source, msg: None)

    asyncio.run(sync_tr_realtime.listen_forever("inst-1"))

    assert seen == ["inst-1"]


# ── The receive loop itself (v2.4.2) ─────────────────────────────────────────
#
# _run_one_session was faked wholesale by every test above, so nothing ever
# exercised the loop inside it. That loop ran api._recv_subscription()
# concurrently per topic, which is several concurrent ws.recv() calls on one
# websocket - forbidden. It raised ConcurrencyError on the FIRST iteration
# every time, so the listener connected, logged "listening on [...]", died and
# reconnected forever without processing a single push. Shipped in v1.17,
# found in production four releases later.
#
# These drive the real loop against a fake api, which is the level the bug
# lived at.

class FakeApi:
    """Speaks the shape api.recv() really returns, enforces the one rule the
    real websocket enforces (no concurrent recv), and can refuse a topic the
    way Trade Republic refuses an unknown one."""

    def __init__(self, pushes, refuse=()):
        self._pushes = list(pushes)
        self._refuse = set(refuse)
        self.in_recv = False
        self.recv_calls = 0
        self.subscribed = []
        self._pending_answers = []

    async def subscribe(self, payload):
        self.subscribed.append(payload["type"])
        sub_id = f"sub-{len(self.subscribed)}"
        # Each subscription answers once; a refused one answers with an error,
        # asynchronously, exactly as TR does.
        self._pending_answers.append((sub_id, payload, payload["type"] in self._refuse))
        return sub_id

    async def recv(self):
        from pytr.api import TradeRepublicError

        if self.in_recv:
            raise RuntimeError("cannot call recv while another coroutine is already running recv")
        self.in_recv = True
        try:
            self.recv_calls += 1
            if self._pending_answers:
                sub_id, payload, refused = self._pending_answers.pop(0)
                if refused:
                    raise TradeRepublicError(sub_id, payload, {"errorCode": "BAD_SUBSCRIPTION_TYPE"})
                return sub_id, payload, {}
            if not self._pushes:
                raise _StopLoop
            push = self._pushes.pop(0)
            if isinstance(push, tuple):  # (subscription, payload), e.g. a ticker tick
                return "sub-t", push[0], push[1]
            return "sub-1", {"type": "cash"}, push
        finally:
            self.in_recv = False


class _StopLoop(Exception):
    """Ends the otherwise-infinite listen loop deterministically."""


def _drive(monkeypatch, pushes, has_crypto=True, refuse=(), no_throttle=True, tickers=(), price_writes=None, notified=None):
    """Run _run_one_session's real body against FakeApi, faking only the
    boundaries it cannot own here (credentials, database, the app callback)."""
    api = FakeApi(pushes, refuse=refuse)
    fetches = []
    # The 30s floor between fetch cycles is exercised by its own test below;
    # everywhere else it would just mask what is being asserted.
    if no_throttle:
        monkeypatch.setattr(sync_tr_realtime, "MIN_FETCH_INTERVAL_S", 0)

    class FakeCur:
        def execute(self, *_a, **_k): pass
        def fetchall(self): return []
        def fetchone(self): return None
        def close(self): pass

    class FakeConn:
        def cursor(self, **_k): return FakeCur()
        def commit(self): pass
        def close(self): pass

    monkeypatch.setattr(sync_tr_realtime, "_credentials", lambda _i: ("phone", "pin", "TR"))
    monkeypatch.setattr(sync_tr_realtime, "_get_api", lambda *a, **k: api)
    monkeypatch.setattr(sync_tr_realtime, "get_conn", lambda: FakeConn())
    monkeypatch.setattr(sync_tr_realtime, "_resolve_db_institution", lambda *_a: "inst-1")
    monkeypatch.setattr(sync_tr_realtime, "institution_owner_id", lambda *_a: "user-owner")
    monkeypatch.setattr(sync_tr_realtime, "_get_securities_accounts", lambda _a: ({"default": ["040575"]}, has_crypto))
    monkeypatch.setattr(sync_tr_realtime, "upsert_account", lambda *a, **k: "acc-1")
    monkeypatch.setattr(sync_tr_realtime, "_notify_and_followup", lambda *_a: None)

    async def fake_ticker_topics(*_a):
        return [{"type": "ticker", "id": t} for t in tickers]

    monkeypatch.setattr(sync_tr_realtime, "_ticker_topics", fake_ticker_topics)

    def fake_write(_cur, institution_id, prices):
        if price_writes is not None:
            price_writes.append(dict(prices))
        return len(prices)

    monkeypatch.setattr(sync_tr_realtime, "_write_live_prices", fake_write)
    monkeypatch.setattr(sync_tr_realtime, "_notify", lambda *_a: notified.append(1) if notified is not None else None)

    async def fake_fetch(*_a, **kw):
        fetches.append(1)
        return ({"positions": 0, "cash_cents": 0}, kw.get("known_tx_ids", set()))

    monkeypatch.setattr(sync_tr_realtime, "_fetch_and_write_once", fake_fetch)
    api.save_websession = lambda: None

    try:
        asyncio.run(sync_tr_realtime._run_one_session("inst-1"))
    except _StopLoop:
        pass
    return api, fetches


def test_the_loop_does_not_call_recv_concurrently(monkeypatch):
    # The v1.17 bug: one receive task per topic is several concurrent reads on
    # one websocket. FakeApi raises exactly what websockets raises.
    api, _ = _drive(monkeypatch, pushes=["push"])
    assert api.recv_calls > 0


def test_a_push_triggers_a_fetch(monkeypatch):
    _, fetches = _drive(monkeypatch, pushes=["real-push"])
    assert len(fetches) == 1


def test_every_push_triggers_a_fetch(monkeypatch):
    _, fetches = _drive(monkeypatch, pushes=["p1", "p2", "p3"])
    assert len(fetches) == 3


def test_connecting_is_not_a_change(monkeypatch):
    # Each subscription answers once with its current state. Treating those as
    # changes meant a full Trade Republic fetch per topic on every reconnect,
    # and this reconnects with backoff.
    _, fetches = _drive(monkeypatch, pushes=[])
    assert fetches == []


def test_the_fetch_cycle_runs_inside_the_listener_loop(monkeypatch):
    # It used to call asyncio.run() itself, which a running loop refuses: every
    # push killed the session it arrived on, and the listener reconnected. The
    # test above fakes the whole cycle, so it could not see it; this one only
    # fakes what the cycle reads and writes.
    async def nothing_new(*_a):
        return {}, [], {}, {}, []

    written = []
    monkeypatch.setattr(sync_tr, "_fetch_all", nothing_new)
    monkeypatch.setattr(sync_tr, "record_balance", lambda *_a: None)
    monkeypatch.setattr(sync_tr, "_sync_transactions", lambda *_a: 0)
    monkeypatch.setattr(sync_tr, "match_sale_credits", lambda *_a: 0)
    monkeypatch.setattr(sync_tr, "write_sync_log", lambda _cur, source, *_a: written.append(source))

    class Cur:
        def execute(self, sql, params=()):
            if sql.startswith('DELETE FROM "Holding"'):
                written.append(params)

    async def one_push():
        return await sync_tr._fetch_and_write_once(
            object(), Cur(), institution_id="i", sec_accounts={}, has_crypto=False,
            cash_account_id="c", known_tx_ids=set(), source="tr-realtime:i", scope_institution_id="i",
        )

    summary, _ = asyncio.run(one_push())
    assert summary["positions"] == 0
    # And the crypto clean-up is on this connection's own account, never "tr:cto",
    # which is the instance owner's.
    assert written == [("tr:i:cto",), "tr-realtime:i"]


def test_a_refused_topic_does_not_kill_the_session(monkeypatch):
    # The v2.4.2 bug, from production: TR answers an unknown topic with
    # BAD_SUBSCRIPTION_TYPE, asynchronously. That error used to propagate out
    # of the session and the listener reconnected forever.
    _, fetches = _drive(monkeypatch, pushes=["p1"], refuse=("compactPortfolioByType",))
    assert len(fetches) == 1, "the surviving topic must still drive the loop"


def test_every_topic_refused_is_a_real_failure(monkeypatch):
    # Losing one topic costs coverage; losing all of them means the listener
    # would sit there having subscribed to nothing, looking healthy.
    with pytest.raises(RuntimeError, match="accepted none"):
        _drive(monkeypatch, pushes=["p1"], refuse=("cash", "compactPortfolioByType"))


def test_a_chatty_topic_cannot_cause_a_fetch_storm(monkeypatch):
    # Nothing bounded the fetch rate before. A topic pushing on every price
    # tick would have meant a full fetch cycle per tick.
    _, fetches = _drive(monkeypatch, pushes=["p1", "p2", "p3", "p4"], no_throttle=False)
    assert len(fetches) == 1, "the 30s floor must collapse a burst into one fetch"


# ── Live prices (ticker subscriptions) ─────────────────────────────────────────


def _tick(ticker_id, price):
    return ({"type": "ticker", "id": ticker_id}, {"last": {"price": price}})


def test_ticker_price_cents_reads_last_then_bid():
    from sync_tr import ticker_price_cents

    assert ticker_price_cents({"last": {"price": "69135.48"}}) == 6_913_548
    assert ticker_price_cents({"bid": {"price": "2030.92"}}) == 203_092
    assert ticker_price_cents({}) == 0
    assert ticker_price_cents(None) == 0


def test_held_instruments_get_a_ticker_subscription(monkeypatch):
    api, _ = _drive(monkeypatch, pushes=[], tickers=["XF000BTC0017.BHS"])
    assert "ticker" in api.subscribed


def test_a_tick_rewrites_the_price_and_never_triggers_a_full_fetch(monkeypatch):
    writes, notified = [], []
    _, fetches = _drive(
        monkeypatch,
        pushes=[_tick("XF000BTC0017.BHS", "69200.00")],
        tickers=["XF000BTC0017.BHS"],
        price_writes=writes,
        notified=notified,
    )
    assert fetches == []
    assert writes == [{"XF000BTC0017": 6_920_000}]
    assert notified == [1]


def test_a_burst_of_ticks_is_written_once_with_the_latest_prices(monkeypatch):
    writes = []
    pushes = [
        _tick("XF000BTC0017.BHS", "69200.00"),
        _tick("XF000BTC0017.BHS", "69210.00"),
        _tick("XF000ETH0019.BHS", "2031.00"),
    ]
    _drive(monkeypatch, pushes=pushes, tickers=["XF000BTC0017.BHS", "XF000ETH0019.BHS"], price_writes=writes)
    # The first tick is written at once; the rest wait for the 30s interval.
    assert writes == [{"XF000BTC0017": 6_920_000}]


def test_a_cash_push_still_triggers_a_fetch_alongside_ticks(monkeypatch):
    _, fetches = _drive(
        monkeypatch, pushes=[_tick("XF000BTC0017.BHS", "69200.00"), "cash-push"], tickers=["XF000BTC0017.BHS"]
    )
    assert len(fetches) == 1


# ── _write_live_prices against PostgreSQL ──────────────────────────────────────


@pytest.fixture
def cur():
    import os

    psycopg2 = pytest.importorskip("psycopg2")
    extras = pytest.importorskip("psycopg2.extras")

    url = os.environ.get("DATABASE_URL")
    if not url:
        pytest.skip("DATABASE_URL not set")
    conn = psycopg2.connect(url)
    try:
        cursor = conn.cursor(cursor_factory=extras.RealDictCursor)
        yield cursor
        cursor.close()
    finally:
        conn.rollback()
        conn.close()


def _holding(cur, institution_id, sync_id, isin, price):
    import uuid

    account_id = str(uuid.uuid4())
    cur.execute(
        'INSERT INTO "Account" (id, name, type, "institutionId", "syncId", "updatedAt") VALUES (%s, %s, %s, %s, %s, NOW())',
        (account_id, "Crypto", "CRYPTO", institution_id, sync_id),
    )
    cur.execute(
        'INSERT INTO "Holding" (id, "accountId", ticker, name, quantity, "lastPriceCents", "updatedAt") '
        "VALUES (%s, %s, %s, %s, 1, %s, NOW())",
        (str(uuid.uuid4()), account_id, isin, isin, price),
    )
    return account_id


def _price(cur, account_id):
    cur.execute('SELECT "lastPriceCents" FROM "Holding" WHERE "accountId" = %s', (account_id,))
    return int(cur.fetchone()["lastPriceCents"])


def test_live_prices_reach_only_this_connections_holdings(cur):
    import uuid

    mine, other = (f"test-inst-{uuid.uuid4().hex[:8]}" for _ in range(2))
    for inst in (mine, other):
        cur.execute('INSERT INTO "Institution" (id, name, "createdAt") VALUES (%s, %s, NOW())', (inst, inst))
    tr = _holding(cur, mine, f"tr:{mine}:crypto", "XF000BTC0017", 6_900_000)
    someone_elses = _holding(cur, other, f"tr:{other}:crypto", "XF000BTC0017", 6_900_000)
    manual = _holding(cur, mine, None, "XF000BTC0017", 6_900_000)

    assert sync_tr_realtime._write_live_prices(cur, mine, {"XF000BTC0017": 6_920_000}) == 1
    assert _price(cur, tr) == 6_920_000
    assert _price(cur, someone_elses) == 6_900_000
    assert _price(cur, manual) == 6_900_000
    # An unchanged price is not a change: no write, so no tab refresh either.
    assert sync_tr_realtime._write_live_prices(cur, mine, {"XF000BTC0017": 6_920_000}) == 0
