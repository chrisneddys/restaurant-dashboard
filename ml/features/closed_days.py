"""Days ahead that someone has marked closed on Store checks.

Only days ahead. A past mark is about the crew's checks, not the till:
Hollywood has one on 2026-10-29, a full day of sales. What a past day took is
in the sales table.
"""
from __future__ import annotations

import datetime as dt

from ml.db import connect


def load_closed_days(store_id: str, today: dt.date) -> frozenset[dt.date]:
    sql = '''
        SELECT "businessDate" FROM "CheckClosure"
        WHERE "storeId" = %s AND "businessDate" >= %s
    '''
    with connect() as conn, conn.cursor() as cur:
        cur.execute(sql, (store_id, today))
        return frozenset(row[0] for row in cur.fetchall())
