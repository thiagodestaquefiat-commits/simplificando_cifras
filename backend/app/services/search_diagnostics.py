"""Últimas falhas da busca, para descobrir a causa sem precisar dos logs do Railway.

Aparece em /health (público): só a etapa, o motivo técnico e a duração. Nunca o que a pessoa digitou,
quem buscou, endereço com chave ou mensagem de erro. Fica só na memória do processo.
"""
from __future__ import annotations

import threading
from collections import deque
from datetime import datetime, timezone

_events: deque = deque(maxlen=20)
_lock = threading.Lock()


def record(step: str, reason: str, seconds: float | None = None) -> None:
    with _lock:
        _events.append({"at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "step": step,
                        "reason": reason, "seconds": None if seconds is None else round(seconds, 1)})


_successes: dict[str, dict] = {}


def success(step: str, seconds: float | None = None) -> None:
    with _lock:
        item = _successes.setdefault(step, {"count": 0, "slowest": 0.0})
        item["count"] += 1
        if seconds is not None:
            item["slowest"] = round(max(item["slowest"], seconds), 1)
            item["last"] = round(seconds, 1)


def recent() -> list[dict]:
    with _lock:
        return list(_events)


def successes() -> dict:
    with _lock:
        return {step: dict(item) for step, item in _successes.items()}
