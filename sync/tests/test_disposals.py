"""A synced position that shrinks or disappears becomes a Sale.

DB-backed like test_db_ownership.py: skipped without DATABASE_URL, and every
test runs in a transaction that is rolled back. All figures are fictional.
"""
import datetime
import uuid
from decimal import Decimal

import psycopg2.extras
import pytest
from test_db_ownership import _connect

from disposals import match_sale_credits, record_disposals, snapshot_holdings

DAY = datetime.datetime(2026, 3, 10, 12, tzinfo=datetime.UTC)


@pytest.fixture
def cur():
    conn = _connect()
    try:
        cursor = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
        yield cursor
        cursor.close()
    finally:
        conn.rollback()
        conn.close()


def _account(cur, kind: str) -> str:
    account_id = f"test-{kind}-{uuid.uuid4().hex[:8]}"
    cur.execute(
        'INSERT INTO "Account" (id, name, type, "updatedAt") VALUES (%s, %s, %s, NOW())',
        (account_id, kind, "CHECKING" if kind == "cash" else "INVESTMENT"),
    )
    return account_id


def _hold(cur, account_id: str, ticker: str, name: str, quantity: str, price_cents: int, cost_cents: int | None):
    cur.execute(
        """
        INSERT INTO "Holding" (id, "accountId", ticker, name, quantity, "lastPriceCents", "costBasisCents", "createdAt", "updatedAt")
        VALUES (%s, %s, %s, %s, %s, %s, %s, NOW(), NOW())
        """,
        (str(uuid.uuid4()), account_id, ticker, name, quantity, price_cents, cost_cents),
    )


def _set_quantity(cur, account_id: str, ticker: str, quantity: str | None):
    if quantity is None:
        cur.execute('DELETE FROM "Holding" WHERE "accountId" = %s AND ticker = %s', (account_id, ticker))
    else:
        cur.execute('UPDATE "Holding" SET quantity = %s WHERE "accountId" = %s AND ticker = %s', (quantity, account_id, ticker))


def _credit(cur, cash_id: str, label: str, cents: int, when=DAY, securities=True) -> str:
    tx_id = str(uuid.uuid4())
    cur.execute(
        """
        INSERT INTO "Transaction" (id, "accountId", "syncId", date, label, "amountCents", "isSecuritiesMovement")
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (tx_id, cash_id, f"test-{tx_id}", when, label, cents, securities),
    )
    return tx_id


def _sales(cur, account_id: str) -> list[dict]:
    cur.execute(
        'SELECT ticker, name, quantity, "proceedsCents", "costBasisCents", source, estimated, "transactionId"'
        ' FROM "Sale" WHERE "accountId" = %s ORDER BY ticker',
        (account_id,),
    )
    return cur.fetchall()


@pytest.fixture
def portfolio(cur):
    """A CTO holding A (100 at 100 EUR, cost 8 000) and B (50 at 100, cost 4 000)."""
    cto = _account(cur, "cto")
    _hold(cur, cto, "XX000000000A", "Fonds A", "100", 100_00, 8_000_00)
    _hold(cur, cto, "XX000000000B", "Fonds B", "50", 100_00, 4_000_00)
    return cto


def test_a_position_that_disappears_is_a_sale_at_its_whole_cost_basis(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", None)

    assert record_disposals(cur, portfolio, before, DAY) == 1
    [sale] = _sales(cur, portfolio)
    assert sale["ticker"] == "XX000000000A"
    assert sale["name"] == "Fonds A"
    assert Decimal(sale["quantity"]) == 100
    assert sale["costBasisCents"] == 8_000_00
    assert sale["proceedsCents"] == 10_000_00  # estimated at the last price
    assert sale["source"] == "SYNC"
    assert sale["estimated"] is True
    assert sale["transactionId"] is None


def test_a_position_that_shrinks_is_a_sale_of_the_difference_at_average_cost(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", "40")

    assert record_disposals(cur, portfolio, before, DAY) == 1
    [sale] = _sales(cur, portfolio)
    assert Decimal(sale["quantity"]) == 60
    assert sale["costBasisCents"] == 4_800_00


def test_an_empty_statement_is_not_a_sale_of_everything(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    cur.execute('DELETE FROM "Holding" WHERE "accountId" = %s', (portfolio,))

    assert record_disposals(cur, portfolio, before, DAY) == 0
    assert _sales(cur, portfolio) == []


def test_unchanged_and_growing_positions_are_not_sales(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000B", "60")

    assert record_disposals(cur, portfolio, before, DAY) == 0


def test_rounding_on_fractional_shares_is_not_a_sale(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", "99.996")  # 0.40 EUR worth

    assert record_disposals(cur, portfolio, before, DAY) == 0


def test_a_position_without_cost_basis_is_not_recorded(cur):
    cto = _account(cur, "cto")
    _hold(cur, cto, "XX000000000C", "Fonds C", "10", 100_00, None)
    _hold(cur, cto, "XX000000000D", "Fonds D", "10", 100_00, 1_000_00)
    before = snapshot_holdings(cur, cto)
    _set_quantity(cur, cto, "XX000000000C", None)

    assert record_disposals(cur, cto, before, DAY) == 0


def test_the_broker_credit_replaces_the_estimate_once(cur, portfolio):
    cash = _account(cur, "cash")
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", None)
    record_disposals(cur, portfolio, before, DAY)
    credit = _credit(cur, cash, "Fonds A - Verkaufsorder", 9_990_00)

    assert match_sale_credits(cur, cash, [portfolio]) == 1
    [sale] = _sales(cur, portfolio)
    assert sale["proceedsCents"] == 9_990_00
    assert sale["transactionId"] == credit
    assert sale["estimated"] is False
    assert match_sale_credits(cur, cash, [portfolio]) == 0  # a second sync changes nothing


def test_a_dividend_or_a_distant_credit_is_not_the_sale(cur, portfolio):
    cash = _account(cur, "cash")
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", None)
    record_disposals(cur, portfolio, before, DAY)
    _credit(cur, cash, "Fonds A - Dividende", 25_00, securities=False)
    _credit(cur, cash, "Fonds A - Verkaufsorder", 9_990_00, when=DAY + datetime.timedelta(days=12))
    _credit(cur, cash, "Fonds A - Verkaufsorder", 2_000_00)  # far below the estimate

    assert match_sale_credits(cur, cash, [portfolio]) == 0
    assert _sales(cur, portfolio)[0]["estimated"] is True


def test_two_sales_never_share_one_credit(cur, portfolio):
    cash = _account(cur, "cash")
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", "50")
    record_disposals(cur, portfolio, before, DAY)
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", None)
    record_disposals(cur, portfolio, before, DAY + datetime.timedelta(days=1))
    first = _credit(cur, cash, "Fonds A - Verkaufsorder", 4_990_00)
    second = _credit(cur, cash, "Fonds A - Verkaufsorder", 5_010_00, when=DAY + datetime.timedelta(days=1))

    assert match_sale_credits(cur, cash, [portfolio]) == 2
    assert {s["transactionId"] for s in _sales(cur, portfolio)} == {first, second}


def test_a_name_with_like_wildcards_is_matched_literally(cur):
    cto = _account(cur, "cto")
    cash = _account(cur, "cash")
    _hold(cur, cto, "XX000000000E", "S&P 500_EUR 100%", "10", 100_00, 900_00)
    _hold(cur, cto, "XX000000000F", "Autre", "1", 100_00, 100_00)
    before = snapshot_holdings(cur, cto)
    _set_quantity(cur, cto, "XX000000000E", None)
    record_disposals(cur, cto, before, DAY)
    _credit(cur, cash, "S&P 500XEUR 1000 - Verkaufsorder", 1_000_00)  # what an unescaped _ / % would accept

    assert match_sale_credits(cur, cash, [cto]) == 0
    _credit(cur, cash, "S&P 500_EUR 100% - Verkaufsorder", 1_000_00)
    assert match_sale_credits(cur, cash, [cto]) == 1


def _crypto_account(cur) -> str:
    account_id = f"test-crypto-{uuid.uuid4().hex[:8]}"
    cur.execute('INSERT INTO "Account" (id, name, type, "updatedAt") VALUES (%s, %s, %s, NOW())', (account_id, "crypto", "CRYPTO"))
    return account_id


def _portfolio_figures(cur, account_id: str) -> list[tuple]:
    cur.execute('SELECT "portfolioValueBeforeCents", "portfolioCostBeforeCents" FROM "Sale" WHERE "accountId" = %s', (account_id,))
    return [(r["portfolioValueBeforeCents"], r["portfolioCostBeforeCents"]) for r in cur.fetchall()]


def test_a_crypto_sale_records_the_whole_crypto_portfolio_before_it(cur):
    # v2.24, French global-portfolio method: V and C span every crypto account.
    wallet = _crypto_account(cur)
    other = _crypto_account(cur)
    _hold(cur, wallet, "BTC", "Bitcoin", "1", 30_000_00, 20_000_00)
    _hold(cur, wallet, "ETH", "Ethereum", "10", 2_000_00, 15_000_00)
    _hold(cur, other, "SOL", "Solana", "100", 100_00, 5_000_00)
    before = snapshot_holdings(cur, wallet)
    _set_quantity(cur, wallet, "BTC", "0.5")
    _set_quantity(cur, wallet, "ETH", "5")

    assert record_disposals(cur, wallet, before, DAY) == 2
    # Both sales of the pass share the figures from before it.
    assert _portfolio_figures(cur, wallet) == [(60_000_00, 40_000_00), (60_000_00, 40_000_00)]


def test_a_crypto_sale_without_every_cost_basis_records_no_figures(cur):
    wallet = _crypto_account(cur)
    other = _crypto_account(cur)
    _hold(cur, wallet, "BTC", "Bitcoin", "1", 30_000_00, 20_000_00)
    _hold(cur, other, "SOL", "Solana", "100", 100_00, None)
    before = snapshot_holdings(cur, wallet)
    _set_quantity(cur, wallet, "BTC", "0.5")
    assert record_disposals(cur, wallet, before, DAY) == 1
    assert _portfolio_figures(cur, wallet) == [(None, None)]


def test_a_securities_sale_records_no_crypto_figures(cur, portfolio):
    before = snapshot_holdings(cur, portfolio)
    _set_quantity(cur, portfolio, "XX000000000A", None)
    record_disposals(cur, portfolio, before, DAY)
    assert _portfolio_figures(cur, portfolio) == [(None, None)]
