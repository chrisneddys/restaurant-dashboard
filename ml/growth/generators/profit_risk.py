"""profit_risk generator — fires when projected 7-day net profit margin
falls below threshold. Reuses the forecast revenue / food cost queries from
food_cost_risk for consistency; labor from HarriDailyLabor with the store's
employer payroll tax on top, app fees from the last four weeks of orders, and
overhead from the Store.fixedMonthly* fields and the store's own added costs.

These are the P&L's costs, by the P&L's rules. Until 2026-12-24 fees and payroll
tax were left out, which made a week look about 15 points better than the P&L
would later say it was, so no card fired from June on.

A cost that is not on file is MISSING, not $0. Every missing cost makes the
projected profit look better than it is, so a projection with gaps is an
upper bound on margin: if it is under the threshold anyway, the risk is real
(and the missing inputs are named on the card); if it is over, nothing can be
said and nothing is emitted. Labor with no Harri rows, rent not entered, and
forecast items with no unit cost are the gaps tracked here, and so are app
orders with neither a recorded fee nor a rate. Towels, cleaning
and fixed labor are optional lines a store may genuinely not have; when they
are not entered they are named too, but do not by themselves block a card.
"""
from __future__ import annotations

import datetime as dt

from ml.growth.types import GrowthOpportunity, Evidence
from ml.growth.impact import profit_risk_impact
from ml.growth.shared import load_forecast_food_cost


_HORIZON_DAYS = 7
_MARGIN_FLAG_THRESHOLD = 0.10  # spec §3.2: flag when projected margin < 10%
_FEE_DAYS = 28  # four of each weekday
_DAYS_PER_MONTH = 365.25 / 12  # monthlyCostForDays in src/lib/pnl.ts
# FIRST_PARTY_PLATFORMS in src/lib/first-party-platforms.ts: no fee on these.
_FIRST_PARTY = ["css-pos", "bnm-web", "d2c-eater-website"]


def _fetch_scalar(cur) -> float | None:
    rows = cur.fetchall()
    if not rows or rows[0][0] is None:
        return None
    return float(rows[0][0])


def _load_forecast_revenue(conn, store_id):
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT SUM(COALESCE("reconciledRevenue", "predictedRevenue"))
            FROM (
              SELECT DISTINCT ON ("forecastDate") "forecastDate",
                     "reconciledRevenue", "predictedRevenue"
              FROM "ForecastDailyRevenue"
              WHERE "storeId" = %s AND "hourBucket" = 0
                AND "forecastSource" = 'native'
                AND "forecastDate" >= CURRENT_DATE
                AND "forecastDate" <  CURRENT_DATE + %s
              ORDER BY "forecastDate", "generatedAt" DESC
            ) f
            ''',
            (store_id, _HORIZON_DAYS),
        )
        val = _fetch_scalar(cur)
    return val


def _load_forecast_labor(conn, store_id):
    """Trailing-30d average of what a day's pay cost, payroll tax included,
    × 7 days. Days Harri has not filled in (null or 0) are not free days, and
    today is still being worked, so neither is averaged."""
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT AVG(l."actualCost") * (1 + GREATEST(COALESCE(MAX(s."employerPayrollTaxRate"), 0), 0))
            FROM "HarriDailyLabor" l
            JOIN "Store" s ON s.id = l."storeId"
            WHERE l."storeId" = %s AND l."actualCost" > 0
              AND l.date >= CURRENT_DATE - 30 AND l.date < CURRENT_DATE
            ''',
            (store_id,),
        )
        val = _fetch_scalar(cur)
    if val is None:
        return None  # no labor on file: missing, not free
    return val * _HORIZON_DAYS


def _load_fee_share(conn, store_id):
    """What the delivery apps kept as a share of ALL sales over the last four
    weeks, by commission-core.ts's rule: the recorded fee when Otter sent one,
    else the store's own rate on the price after discounts.

    Returns (share, app orders with neither a fee nor a rate), or None with no
    orders on file."""
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT SUM(ticket) AS sales,
                   SUM(CASE WHEN house THEN 0
                            WHEN commission <> 0 THEN ABS(commission)
                            ELSE COALESCE(rate, 0) * GREATEST(ticket, 0) END) AS fees,
                   COUNT(*) FILTER (WHERE NOT house AND commission = 0 AND rate IS NULL) AS unpriced
            FROM (
              SELECT COALESCE(o.subtotal, 0) + COALESCE(o.discount, 0) AS ticket,
                     COALESCE(o.commission, 0) AS commission,
                     o.platform = ANY(%s) AS house,
                     CASE o.platform
                       WHEN 'ubereats' THEN CASE WHEN o."fulfillmentMode" = 'FULFILLMENT_MODE_PICKUP'
                         THEN s."uberPickupCommissionRate" ELSE s."uberCommissionRate" END
                       WHEN 'doordash' THEN CASE WHEN o."fulfillmentMode" = 'FULFILLMENT_MODE_PICKUP'
                         THEN s."doordashPickupCommissionRate" ELSE s."doordashCommissionRate" END
                       WHEN 'grubhub' THEN s."grubhubCommissionRate"
                     END AS rate
              FROM "OtterOrder" o
              JOIN "Store" s ON s.id = o."storeId"
              WHERE o."storeId" = %s
                AND o."orderStatus" IS DISTINCT FROM 'OFO_STATUS_CANCELED'
                AND o."referenceTimeLocal" >= CURRENT_DATE - %s
                AND o."referenceTimeLocal" < CURRENT_DATE
            ) t
            ''',
            (_FIRST_PARTY, store_id, _FEE_DAYS),
        )
        rows = cur.fetchall()
    if not rows or rows[0][0] is None or float(rows[0][0]) <= 0:
        return None
    sales, fees, unpriced = rows[0]
    return float(fees or 0.0) / float(sales), int(unpriced or 0)


def _load_overhead_7d(conn, store_id, has_harri_labor):
    """A week of the monthly fixed costs on Store plus the store's own added
    costs, with the ones not entered named. The labor budget counts only when
    Harri has no pay on file: it stands in for the same wages.
    Returns (dollars over 7 days, [missing required], [not entered])."""
    with conn.cursor() as cur:
        cur.execute(
            '''
            SELECT "fixedMonthlyRent", "fixedMonthlyLabor",
                   "fixedMonthlyTowels", "fixedMonthlyCleaning",
                   (SELECT SUM(CASE frequency WHEN 'WEEKLY' THEN amount * 52.0 / 12
                                              WHEN 'YEARLY' THEN amount / 12
                                              ELSE amount END)
                    FROM "StoreFixedExpense" WHERE "storeId" = %s AND "isActive")
            FROM "Store" WHERE id = %s
            ''',
            (store_id, store_id),
        )
        rows = cur.fetchall()
    if not rows:
        return 0.0, ["rent"], []
    rent, fixed_labor, towels, cleaning, added = rows[0]
    if has_harri_labor:
        fixed_labor = 0.0
    missing = [] if rent is not None else ["rent"]
    not_entered = [
        name for name, v in (("fixed labor", fixed_labor), ("towels", towels), ("cleaning", cleaning))
        if v is None
    ]
    monthly = sum(float(v) for v in (rent, fixed_labor, towels, cleaning, added) if v is not None)
    return monthly * (_HORIZON_DAYS / _DAYS_PER_MONTH), missing, not_entered


def generate(conn, *, store_id: str, as_of_date: dt.date) -> list[GrowthOpportunity]:
    revenue = _load_forecast_revenue(conn, store_id)
    if revenue is None or revenue <= 0:
        return []
    labor = _load_forecast_labor(conn, store_id)
    food = load_forecast_food_cost(conn, store_id, _HORIZON_DAYS)
    overhead, missing, not_entered = _load_overhead_7d(conn, store_id, labor is not None)
    fee_share = _load_fee_share(conn, store_id)

    if labor is None:
        missing.append("labor (no Harri hours in the last 30 days)")
    if food is None:
        missing.append("food cost (no item forecast)")
    elif not food.is_complete:
        missing.append(
            f"food cost for {len(food.unmatched)} forecast item(s) with no cost on file "
            f"({food.unmatched_names()})"
        )
    if fee_share is None:
        missing.append("app fees (no orders in the last four weeks)")
    elif fee_share[1] > 0:
        missing.append(f"app fees on {fee_share[1]} order(s) with no fee and no rate on file")
    fees = revenue * fee_share[0] if fee_share is not None else 0.0
    food_cost = food.matched_cost if food is not None else 0.0

    profit = profit_risk_impact(
        forecast_revenue=revenue, forecast_labor=labor or 0.0,
        forecast_food_cost=food_cost, fixed_overhead=overhead, app_fees=fees,
    )
    margin = profit / revenue
    if margin >= _MARGIN_FLAG_THRESHOLD:
        # Healthy — or, with costs missing, not knowable. Either way no card:
        # a margin computed with costs left out is only an upper bound.
        return []

    caveats = [
        "labor projected as 30d trailing average, payroll tax included; weekly variance not captured",
        "app fees at the share of sales they took over the last four weeks",
        "overhead prorated linearly from monthly inputs",
    ]
    if missing or not_entered:
        gaps = missing + [f"{n} (not entered)" for n in not_entered]
        caveats.insert(0, (
            "left out because not on file: " + "; ".join(gaps)
            + " — the real margin is lower than shown"
        ))
    bound = "at most " if (missing or not_entered) else ""

    evidence = [
        Evidence(kind="forecast_revenue",  ref="ForecastDailyRevenue",  value=round(revenue, 2)),
        Evidence(kind="fixed_overhead_7d", ref="Store.fixedMonthly*",    value=round(overhead, 2)),
    ]
    if labor is not None:
        evidence.append(Evidence(kind="forecast_labor", ref="HarriDailyLabor", value=round(labor, 2)))
    if fee_share is not None:
        evidence.append(Evidence(kind="app_fees", ref="OtterOrder", value=round(fees, 2)))
    if food is not None:
        evidence.append(Evidence(kind="forecast_food_cost", ref="DailyCogsItem×Forecast", value=round(food_cost, 2)))
    if missing:
        evidence.append(Evidence(kind="missing_inputs", ref="derived", value="; ".join(missing)))

    return [GrowthOpportunity(
        store_id=store_id, as_of_date=as_of_date.isoformat(),
        opportunity_type="profit_risk",
        title=f"7-day projected margin {bound}{margin*100:.1f}% (forecast)",
        estimated_dollar_impact=round(profit, 2),  # signed — negative = loss
        horizon_days=_HORIZON_DAYS,
        # Every input complete: medium (it is still a forecast). Gaps: low.
        confidence="low" if missing else "medium",
        evidence=evidence,
        caveats=caveats,
        suggested_action=(
            "Cross-check the labor schedule for the coming week and the menu "
            "engineering tab for high-cost movers. Tighten the staffing forecast "
            "if hourly orders projection is below your trigger."
        ),
    )]
