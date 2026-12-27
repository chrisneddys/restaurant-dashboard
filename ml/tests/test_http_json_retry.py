"""One slow answer no longer costs a store its whole day of weather (#549)."""
from __future__ import annotations

import io
import json
import urllib.error

import pytest

from ml import external_signal_sync as sync


def _refused(code: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("http://x", code, "no", None, io.BytesIO(b"why"))


@pytest.fixture
def answers(monkeypatch):
    waits: list[float] = []
    queue: list[object] = []

    def urlopen(_req, timeout):
        a = queue.pop(0)
        if isinstance(a, Exception):
            raise a
        return io.BytesIO(json.dumps(a).encode())

    monkeypatch.setattr(sync.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(sync.time, "sleep", waits.append)
    return queue, waits


def test_asks_again_after_a_slow_or_broken_answer(answers):
    queue, waits = answers
    queue += [TimeoutError("read timed out"), _refused(503), {"ok": 1}]
    assert sync.http_json("http://x") == {"ok": 1}
    assert waits == [5, 20]


def test_a_refusal_is_not_asked_again(answers):
    queue, waits = answers
    queue += [_refused(403)]
    with pytest.raises(RuntimeError, match="HTTP 403: why"):
        sync.http_json("http://x")
    assert waits == []


def test_gives_up_after_the_third_try(answers):
    queue, waits = answers
    queue += [TimeoutError("read timed out")] * 3
    with pytest.raises(TimeoutError):
        sync.http_json("http://x")
    assert not queue
