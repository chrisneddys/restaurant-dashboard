"""Days someone has marked closed, or closing early, on Store checks."""
from __future__ import annotations

import datetime as dt

from ml.db import connect


def load_closed_days(store_id: str, today: dt.date) -> frozenset[dt.date]:
    """Days closed from yesterday on.

    Yesterday, because a closed day also has no trade past midnight. Not
    further back: a past mark is about the crew's checks, not the till.
    Hollywood has one on 2026-10-29, a full day of sales. What a past day took
    is in the sales table.
    """
    sql = '''
        SELECT "businessDate" FROM "CheckClosure"
        WHERE "storeId" = %s AND "businessDate" >= %s
    '''
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql, (store_id, today - dt.timedelta(days=1)))
        return frozenset(row[0] for row in cur.fetchall())


def load_early_closes(store_id: str) -> dict[dt.date, int]:
    """Every day the store closed or will close early, with the minute of the day it did.

    Past ones too: a short day says nothing about what a full one sells.
    """
    sql = '''
        SELECT "businessDate", "closesAtMin" FROM "EarlyClose" WHERE "storeId" = %s
    '''
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql, (store_id,))
        return {row[0]: row[1] for row in cur.fetchall()}
