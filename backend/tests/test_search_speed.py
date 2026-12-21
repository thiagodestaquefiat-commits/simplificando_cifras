"""Busca demorada (21/12/2026): "Tu és + águas purificadoras" ficava até 2 min em "Buscando músicas…"."""
import threading
from pathlib import Path

from app.services import web_search
from app.services.write_queue import SerializedWrites


class Response:
    status_code = 200
    text = '{"response":{"docs":[{"art":"Fulano","dns":"fulano","txt":"Tu És / Águas Purificadoras","url":"tu-es-aguas-purificadoras","tipo":"2"}]}}'


def test_symbols_never_reach_the_cifraclub_query_and_repeats_are_instant(monkeypatch):
    urls = []
    monkeypatch.setattr(web_search, "_search_cache", {})
    monkeypatch.setattr(web_search.httpx, "get", lambda url, **kwargs: urls.append(url) or Response())
    first = web_search.cifraclub_search_documents("Tu és + águas purificadoras")
    assert first and "%2B" not in urls[0] and "+%2B+" not in urls[0]
    assert urls[0].endswith("q=Tu+%C3%A9s+%C3%A1guas+purificadoras")
    assert web_search.cifraclub_search_documents("tu és águas purificadoras") == first
    assert len(urls) == 1, "a mesma busca não consulta o Cifra Club de novo"


def test_failure_is_not_cached(monkeypatch):
    monkeypatch.setattr(web_search, "_search_cache", {})
    calls = []

    def fail(url, **kwargs):
        calls.append(url)
        raise web_search.httpx.ConnectTimeout("x")
    monkeypatch.setattr(web_search.httpx, "get", fail)
    assert web_search.cifraclub_search_documents("Casa") is None
    assert web_search.cifraclub_search_documents("Casa") is None
    assert len(calls) == 2


def test_words_keep_accents_hyphen_and_apostrophe():
    assert web_search._search_words('Pai-nosso (ao vivo): "d\'Ele" + -Rei-') == "Pai-nosso ao vivo d'Ele Rei"


def test_slow_search_does_not_block_and_writes_stay_one_at_a_time():
    release, active, peak, guard = threading.Event(), [0], [0], threading.Lock()

    def inner(environ, start_response):
        if environ["PATH_INFO"] == "/api/music-sources/search":
            release.wait(5)
        elif environ["REQUEST_METHOD"] == "PUT":
            with guard:
                active[0] += 1
                peak[0] = max(peak[0], active[0])
            threading.Event().wait(0.02)
            with guard:
                active[0] -= 1
        return [b"ok"]
    app = SerializedWrites(inner)
    slow = threading.Thread(target=app, args=({"REQUEST_METHOD": "POST", "PATH_INFO": "/api/music-sources/search"}, None))
    slow.start()
    writers = [threading.Thread(target=app, args=({"REQUEST_METHOD": "PUT", "PATH_INFO": "/api/library/songs/x"}, None)) for _ in range(6)]
    for thread in writers:
        thread.start()
    for thread in writers:
        thread.join(2)
    assert slow.is_alive() and not any(thread.is_alive() for thread in writers)
    assert peak[0] == 1
    release.set()
    slow.join(2)


def test_server_serves_several_requests_in_a_single_process():
    root = Path(__file__).resolve().parents[1]
    procfile, dockerfile = (root / "Procfile").read_text(), (root / "Dockerfile").read_text()
    assert "--worker-class gthread --workers 1 --threads 8" in procfile
    assert '"--worker-class", "gthread", "--workers", "1", "--threads", "8"' in dockerfile
