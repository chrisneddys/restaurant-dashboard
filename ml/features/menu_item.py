"""Loaders for the menu-item forecast.

`OtterMenuItem.itemName` is the per-store identifier, stored in the forecast's
`otterItemSkuId` column. Only the best sellers are forecast: an item that sells
twice a week has no pattern to read.
"""
from __future__ import annotations

import pandas as pd

from ml.db import connect


def load_top_items(store_id: str, top_n: int = 30, lookback_days: int = 90) -> list[str]:
    """Most-sold items at a store over the last `lookback_days`.

    Returns a list of itemName strings — used as the otterItemSkuId in
    forecast rows. Excludes modifiers (isModifier = true).
    """
    sql = """
        SELECT "itemName",
               SUM(COALESCE("fpQuantitySold", 0) + COALESCE("tpQuantitySold", 0)) AS qty
        FROM "OtterMenuItem"
        WHERE "storeId" = %s
          AND "isModifier" = false
          AND date >= (CURRENT_DATE - %s::int)
        GROUP BY "itemName"
        HAVING SUM(COALESCE("fpQuantitySold", 0) + COALESCE("tpQuantitySold", 0)) > 0
        ORDER BY qty DESC
        LIMIT %s
    """
    with connect() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, (store_id, lookback_days, top_n))
            return [row[0] for row in cur.fetchall()]


def load_item_quantities(store_id: str, lookback_days: int = 120) -> dict[str, pd.Series]:
    """Quantity sold per day (FP + 3P) for every item on the menu, on the days it sold.

    The whole menu, because an item that was renamed carries on from a name
    that may have left the best sellers. A day an item is missing from is a zero only
    if the store was open, which the caller knows and this does not.
    """
    sql = """
        SELECT "itemName" AS item, date::date AS date,
               SUM(COALESCE("fpQuantitySold", 0) + COALESCE("tpQuantitySold", 0)) AS qty
        FROM "OtterMenuItem"
        WHERE "storeId" = %s
          AND "isModifier" = false
          AND date >= (CURRENT_DATE - %s::int)
        GROUP BY "itemName", date
        ORDER BY "itemName", date
    """
    with connect() as conn:
        df = pd.read_sql_query(sql, conn, params=(store_id, lookback_days))
    return {
        item: pd.Series(rows["qty"].to_numpy(dtype=float), index=pd.DatetimeIndex(rows["date"]))
        for item, rows in df.groupby("item")
    }
