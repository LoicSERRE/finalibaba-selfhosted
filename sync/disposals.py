"""Sales the sync sees happen.

A broker never tells this service "you sold X": a synced position simply comes
back smaller, or not at all. Until v2.24 the position writers overwrote or
deleted the row and the gain the sale locked in vanished with it - the app
then counted reinvested proceeds as new money and lost the realised gain.

So each writer takes a snapshot before it writes and hands it to
record_disposals afterwards: every position that shrank or disappeared becomes
a Sale (source SYNC), its cost basis the sold share of the last known one
(average cost, the method the manual sell dialog uses) and its proceeds
estimated at the last known price. match_sale_credits then swaps that estimate
for the broker's own sale credit, the real net proceeds, once the cash
account's history shows it.
"""
from __future__ import annotations

import datetime
import logging
import uuid
from decimal import Decimal

log = logging.getLogger(__name__)

# Below this, a shrinking position is rounding on fractional shares, not a sale.
MIN_DISPOSAL_CENTS = 50
# A credit matches a sale only this close to it, in days and in amount: prices
# barely move between an order and its settlement, a dividend is far smaller.
MATCH_WINDOW_DAYS = 5
MATCH_AMOUNT_TOLERANCE = Decimal("0.30")


def snapshot_holdings(cur, account_id: str) -> dict[str, dict]:
    """The account's positions as they stand, keyed by ticker."""
    cur.execute(
        'SELECT ticker, name, quantity, "lastPriceCents", "costBasisCents" FROM "Holding" WHERE "accountId" = %s',
        (account_id,),
    )
    return {
        row["ticker"]: {
            "name": row["name"],
            "quantity": Decimal(row["quantity"]),
            "last_price_cents": int(row["lastPriceCents"]),
            "cost_basis_cents": None if row["costBasisCents"] is None else int(row["costBasisCents"]),
        }
        for row in cur.fetchall()
    }


def _disposal(before: dict, remaining_quantity: Decimal) -> dict | None:
    """The sold part of one position, or None when nothing worth a sale left."""
    held = before["quantity"]
    sold = held - remaining_quantity
    if held <= 0 or sold <= 0:
        return None
    proceeds = int((sold * before["last_price_cents"]).to_integral_value())
    if proceeds < MIN_DISPOSAL_CENTS:
        return None
    if before["cost_basis_cents"] is None:
        # No basis, no gain to record: a Sale without one would invent a figure.
        log.warning("Position %s shrank by %s but has no cost basis - not recorded as a sale", before["name"], sold)
        return None
    cost = int((Decimal(before["cost_basis_cents"]) * sold / held).to_integral_value())
    return {"quantity": sold, "proceeds_cents": proceeds, "cost_basis_cents": cost}


def crypto_portfolio_before(cur, account_id: str, before: dict[str, dict]) -> tuple[int, int] | None:
    """V and C of the French global-portfolio method, for a crypto account's
    sales (lib/domain/crypto-global-method.ts): every crypto position the
    account's owner held before this pass, the account's own from `before`
    (its rows are already rewritten), the others as stored. None for any
    other account, or when a position has no cost basis.
    """
    cur.execute('SELECT type, "userId" FROM "Account" WHERE id = %s', (account_id,))
    account = cur.fetchone()
    if not account or account["type"] != "CRYPTO":
        return None
    cur.execute(
        'SELECT h.quantity, h."lastPriceCents", h."costBasisCents" FROM "Holding" h JOIN "Account" a ON a.id = h."accountId" '
        'WHERE a."userId" = %s AND a.type = \'CRYPTO\' AND a.id <> %s',
        (account["userId"], account_id),
    )
    positions = [
        (Decimal(r["quantity"]), int(r["lastPriceCents"]), None if r["costBasisCents"] is None else int(r["costBasisCents"]))
        for r in cur.fetchall()
    ] + [(p["quantity"], p["last_price_cents"], p["cost_basis_cents"]) for p in before.values()]
    if not positions or any(cost is None for _, _, cost in positions):
        return None
    value = sum(int((qty * price).to_integral_value()) for qty, price, _ in positions)
    return value, sum(cost for _, _, cost in positions)


def record_disposals(cur, account_id: str, before: dict[str, dict], when: datetime.datetime | None = None) -> int:
    """Record a Sale for every position that shrank or disappeared since `before`.

    An empty statement is NOT a sale of everything: a broker that answers with
    no lines is far more often a failed call than a liquidated account (see
    mark_holdings_stale), so nothing is recorded when nothing is held after.
    """
    after = snapshot_holdings(cur, account_id)
    if not after:
        if before:
            log.info("Account %s reported no position - no sale inferred from an empty statement", account_id)
        return 0
    when = when or datetime.datetime.now(datetime.UTC)
    # One pass, one taxable disposal: every sale of it shares V and C.
    portfolio = crypto_portfolio_before(cur, account_id, before)
    value_before, cost_before = portfolio if portfolio else (None, None)
    recorded = 0
    for ticker, position in before.items():
        remaining = after[ticker]["quantity"] if ticker in after else Decimal(0)
        sale = _disposal(position, remaining)
        if sale is None:
            continue
        cur.execute(
            """
            INSERT INTO "Sale" (id, "accountId", ticker, name, quantity, "proceedsCents", "costBasisCents",
                                date, source, estimated, "createdAt", "portfolioValueBeforeCents", "portfolioCostBeforeCents")
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'SYNC', TRUE, NOW(), %s, %s)
            """,
            (str(uuid.uuid4()), account_id, ticker, position["name"], str(sale["quantity"]),
             sale["proceeds_cents"], sale["cost_basis_cents"], when, value_before, cost_before),
        )
        recorded += 1
        log.info("Sale recorded: %s x%s, cost basis %d cts (proceeds estimated)", position["name"], sale["quantity"], sale["cost_basis_cents"])
    return recorded


def _like_prefix(name: str) -> str:
    """`<name> - %` as a LIKE pattern, the instrument name taken literally."""
    escaped = name.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"{escaped} - %"


def _closest_credit(candidates: list[dict], estimate: int) -> dict | None:
    """The credit nearest the estimate, if it is near enough to be this sale."""
    if not candidates:
        return None
    best = min(candidates, key=lambda c: abs(int(c["amountCents"]) - estimate))
    if estimate > 0 and abs(Decimal(int(best["amountCents"]) - estimate)) > MATCH_AMOUNT_TOLERANCE * estimate:
        return None
    return best


def match_sale_credits(cur, cash_account_id: str, investment_account_ids: list[str]) -> int:
    """Give each estimated synced sale the broker's real sale credit.

    Trade Republic labels a sale credit "<instrument name> - Verkaufsorder" on
    the cash account. A credit is taken at most once (Sale.transactionId is
    unique), only if it is a securities movement, within MATCH_WINDOW_DAYS of
    the sale and within MATCH_AMOUNT_TOLERANCE of the estimate.
    """
    if not investment_account_ids:
        return 0
    cur.execute(
        """
        SELECT id, name, date, "proceedsCents" FROM "Sale"
        WHERE source = 'SYNC' AND "transactionId" IS NULL AND name IS NOT NULL AND "accountId" = ANY(%s)
        ORDER BY date
        """,
        (investment_account_ids,),
    )
    matched = 0
    for sale in cur.fetchall():
        cur.execute(
            """
            SELECT t.id, t."amountCents" FROM "Transaction" t
            WHERE t."accountId" = %s AND t."amountCents" > 0 AND t."isSecuritiesMovement"
              AND t.label LIKE %s
              AND t.date BETWEEN %s - make_interval(days => %s) AND %s + make_interval(days => %s)
              AND NOT EXISTS (SELECT 1 FROM "Sale" s WHERE s."transactionId" = t.id)
            """,
            (cash_account_id, _like_prefix(sale["name"]), sale["date"], MATCH_WINDOW_DAYS, sale["date"], MATCH_WINDOW_DAYS),
        )
        credit = _closest_credit(cur.fetchall(), int(sale["proceedsCents"]))
        if credit is None:
            continue
        cur.execute(
            'UPDATE "Sale" SET "proceedsCents" = %s, "transactionId" = %s, estimated = FALSE WHERE id = %s',
            (int(credit["amountCents"]), credit["id"], sale["id"]),
        )
        matched += 1
    return matched
