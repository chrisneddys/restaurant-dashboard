"""Loader for the orders-per-hour forecast: OtterHourlySummary.orderCount."""
from __future__ import annotations

import pandas as pd

from ml.db import connect
from ml.features.completeness import (
    load_hourly_coverage,
    trim_incomplete_trailing_days,
)


def load_hourly_orders(store_id: str, lookback_days: int = 540) -> pd.DataFrame:
    sql = """
        SELECT date::date AS date,
               hour AS hour,
               SUM("orderCount")::float AS orders,
               SUM("netSales")::float AS net_sales
        FROM "OtterHourlySummary"
        WHERE "storeId" = %s
          AND date >= (CURRENT_DATE - %s::int)
        GROUP BY date, hour
        ORDER BY date, hour
    """
    with connect() as conn:
        df = pd.read_sql_query(sql, conn, params=(store_id, lookback_days))
    if df.empty:
        return df
    df["date"] = pd.to_datetime(df["date"])
    # Trim before gridding: complete_hourly_grid zero-fills gaps, so a
    # still-syncing day would have its busiest evening hours written as zero.
    df = trim_incomplete_trailing_days(
        df, load_hourly_coverage(store_id, lookback_days)
    )
    return complete_hourly_grid(df)


def complete_hourly_grid(hourly: pd.DataFrame) -> pd.DataFrame:
    if hourly.empty:
        return hourly
    full_dates = pd.date_range(hourly["date"].min(), hourly["date"].max(), freq="D")
    grid = pd.MultiIndex.from_product([full_dates, range(24)], names=["date", "hour"])
    out = hourly.set_index(["date", "hour"]).reindex(grid).reset_index()
    for col in ("orders", "net_sales"):
        if col not in out:
            out[col] = 0.0
        out[col] = out[col].fillna(0.0).astype(float)
    return out.sort_values(["date", "hour"]).reset_index(drop=True)
