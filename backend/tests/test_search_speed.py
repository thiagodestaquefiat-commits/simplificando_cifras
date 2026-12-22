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


def _provider(monkeypatch, answers):
    """Responde por texto pesquisado; qualquer outro texto dá erro 500, como a busca que falhou."""
    from urllib.parse import parse_qs, urlparse

    from app.services.cifraclub_provider import CifraClubMusicSourceProvider
    asked = []

    def get(url, **kwargs):
        query = parse_qs(urlparse(url).query)["q"][0]
        asked.append(query)
        reply = Response()
        reply.status_code = 200 if query in answers else 500
        reply.text = answers.get(query, "")
        return reply
    monkeypatch.setattr(web_search, "_search_cache", {})
    monkeypatch.setattr(web_search.httpx, "get", get)
    return CifraClubMusicSourceProvider(http_client=object()), asked


def test_second_try_with_the_distinctive_part_finds_the_medley(monkeypatch):
    for typed in ("Tu és / águas purificadoras", "Tu és + águas purificadoras", "tu es aguas purificadoras"):
        part = "águas purificadoras" if "á" in typed else "aguas purificadoras"
        provider, asked = _provider(monkeypatch, {part: Response.text})
        found = provider.search(typed)
        assert [item.source_id for item in found] == ["fulano/tu-es-aguas-purificadoras"], typed
        assert asked[-1] == part and len(asked) == 2


def test_second_try_only_happens_after_a_failure(monkeypatch):
    provider, asked = _provider(monkeypatch, {"Esperando na janela": Response.text})
    assert provider.search("Esperando na janela") == []
    assert asked == ["Esperando na janela"]


def test_control_character_in_a_title_does_not_break_the_search():
    assert web_search._parse_search_documents('{"response":{"docs":[{"txt":"Tu \t És\n"}]}}')
    assert web_search._parse_search_documents("<html>erro</html>") is None


def test_health_shows_the_reason_but_never_the_search_or_the_key(monkeypatch):
    from conftest import TestConfig

    from app import create_app
    from app.services import search_diagnostics

    class Proxy:
        supports_render = True

        def get_text(self, url, **kwargs):
            raise web_search.MusicSourceUnavailable("ScraperAPI retornou status 500 api_key=SEGREDO")
    search_diagnostics._events.clear()
    _provider(monkeypatch, {})
    assert web_search.cifraclub_search_documents("musica secreta", None, Proxy()) is None
    response = create_app(TestConfig).test_client().get("/health")
    reasons = [(item["step"], item["reason"]) for item in response.get_json()["searchFailures"]]
    assert reasons == [("cifraclub_direct", "status 500"), ("cifraclub_proxy", "MusicSourceUnavailable 500")]
    assert "secreta" not in response.text and "SEGREDO" not in response.text


def test_refused_direct_search_gives_the_scraper_almost_all_the_time(monkeypatch):
    """22/12/2026: a pesquisa direta dava 400 e o ScraperAPI era cortado em 10s ("Genesis" falhava)."""
    from app.services import search_diagnostics
    from app.services.cifraclub_provider import CifraClubMusicSourceProvider

    class Refused(Response):
        status_code = 400
        text = "Bad Request Genesis"
    monkeypatch.setattr(web_search, "_search_cache", {})
    monkeypatch.setattr(web_search.httpx, "get", lambda url, **kwargs: Refused())

    class Proxy:
        supports_render = True
        timeouts = []

        def get_text(self, url, **kwargs):
            self.timeouts.append(kwargs["timeout_seconds"])
            return Response.text, url
    search_diagnostics._events.clear()
    proxy = Proxy()
    found = CifraClubMusicSourceProvider(http_client=proxy).search("Tu és / águas purificadoras")
    assert found and len(proxy.timeouts) == 1 and proxy.timeouts[0] >= 15
    reason = search_diagnostics.recent()[0]["reason"]
    assert reason.startswith("status 400: Bad Request") and "Genesis" in reason or "*" in reason
    assert search_diagnostics.successes()["cifraclub_proxy"]["count"] >= 1


def test_direct_search_looks_like_the_site():
    assert web_search.CIFRACLUB_SEARCH_HEADERS["Referer"] == "https://www.cifraclub.com.br/"
    assert "python" not in web_search.CIFRACLUB_SEARCH_HEADERS["User-Agent"].lower()
