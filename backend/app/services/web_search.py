from __future__ import annotations

import logging
import re
import threading
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from difflib import SequenceMatcher
from dataclasses import dataclass
from html.parser import HTMLParser
from urllib.parse import urlparse, quote_plus

import json

import httpx

from . import search_diagnostics
from .music_sources import MusicSourceError, MusicSourceTimeout, MusicSourceUnavailable, MusicSourceInvalid, SafeMusicSourceHttpClient

logger = logging.getLogger(__name__)

MAX_RESULTS = 5
MAX_SNIPPET_CHARS = 600
MAX_PAGE_CHARS = 20000
TIMEOUT_SECONDS = 8
SIMPLIFICACIFRAS_HOSTS = ("simplificacifras.com.br", "www.simplificacifras.com.br")
CIFRACLUB_HOSTS = ("cifraclub.com.br", "www.cifraclub.com.br")
CHORD_CLASSES = {"cifra", "chord", "cifra_mono", "g-song", "song-chords"}
SKIPPED_TAGS = {"script", "style", "noscript"}
VOID_TAGS = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}


class _ChordSheetParser(HTMLParser):
    """Guarda o texto de cada <pre>, de cada elemento com class="cifra" ou class="chord" e de cada <article>."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.pre_blocks: list[str] = []
        self.class_blocks: list[str] = []
        self.article_blocks: list[str] = []
        self._stack: list[tuple[str, list[str] | None]] = []
        self._skip_depth = 0

    def handle_starttag(self, tag, attrs):
        if tag in VOID_TAGS:
            if tag == "br":
                self._write("\n")
            return
        if tag in SKIPPED_TAGS:
            self._skip_depth += 1
        classes = set((dict(attrs).get("class") or "").split())
        buffer = None
        if tag == "pre":
            buffer = []
            self.pre_blocks.append(buffer)
        elif classes & CHORD_CLASSES:
            buffer = []
            self.class_blocks.append(buffer)
        elif tag == "article":
            buffer = []
            self.article_blocks.append(buffer)
        self._stack.append((tag, buffer))

    def handle_endtag(self, tag):
        if tag in SKIPPED_TAGS and self._skip_depth:
            self._skip_depth -= 1
        for index in range(len(self._stack) - 1, -1, -1):
            if self._stack[index][0] == tag:
                del self._stack[index:]
                break

    def handle_data(self, data):
        if not self._skip_depth:
            self._write(data)

    def _write(self, text):
        for _tag, buffer in reversed(self._stack):
            if buffer is not None:
                buffer.append(text)
                return


_INVISIBLE_RE = re.compile("[\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\ufeff]")
_ODD_SPACE_RE = re.compile("[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]")


def clean_sheet_text(text: str) -> str:
    """Tira caracteres invisíveis da cifra copiada da página.

    Espaço de largura zero, espaço não separável e afins fazem "D9" deixar de ser reconhecido
    como acorde (vira letra, na cor da letra) e "[Refrão]" deixar de ser título de seção.
    Mantém o alinhamento: espaços especiais viram espaço comum; tab vira 4 espaços.
    """
    text = _INVISIBLE_RE.sub("", str(text or "").replace("\r\n", "\n").replace("\r", "\n"))
    text = _ODD_SPACE_RE.sub(" ", text).replace("\t", "    ")
    return "\n".join(line.rstrip() for line in text.split("\n"))


def extract_chord_sheet(html: str | None, *, include_article: bool = False) -> str | None:
    if not html:
        return None
    parser = _ChordSheetParser()
    parser.feed(html)
    parser.close()
    candidates = (parser.pre_blocks, parser.class_blocks) + ((parser.article_blocks,) if include_article else ())
    for blocks in candidates:
        text = "\n".join(clean_sheet_text("".join(block)).strip("\n") for block in blocks if "".join(block).strip())
        if text.strip():
            return text.strip()[:MAX_PAGE_CHARS]
    return None


# Fontes de página em ordem de prioridade: (nome para log, hosts, aceita <article> como cifra).
# Cifra Club primeiro: tem a cifra original do artista. O simplificacifras publica versões
# simplificadas e costuma não ter a música; fica como segunda opção.
PAGE_SOURCES = (
    ("cifraclub", CIFRACLUB_HOSTS, False),
    ("simplificacifras", SIMPLIFICACIFRAS_HOSTS, True),
)
SITE_DOMAINS = {"simplificacifras": "simplificacifras.com.br", "cifraclub": "cifraclub.com.br"}


@dataclass(frozen=True)
class ChordSheetHit:
    content: str
    url: str
    source_name: str
    key: str | None = None        # tom real da música (ex.: D)
    shape_key: str | None = None  # tom da forma dos acordes escritos (ex.: C em "D com forma de C")
    capo: int | None = None       # casa do capotraste
    artist: str | None = None     # artista informado pela busca do site (quando o usuário não disse)
    title: str | None = None      # título oficial no site


_TAG_RE = re.compile(r"<[^>]+>")
_SCRIPT_RE = re.compile(r"<(script|style|noscript)\b.*?</\1>", re.IGNORECASE | re.DOTALL)
_KEY_RE = re.compile(r"\bTom:\s*([A-G][#b]?m?)(?![\w#])(?:\s*\(\s*com forma de\s*([A-G][#b]?m?)(?![\w#])\s*\))?", re.IGNORECASE)
_CAPO_RE = re.compile(r"\bCapotraste\s*(?::|na)?\s*(\d{1,2})\s*[ªºa°]?\s*casa", re.IGNORECASE)


# O tom do Cifra Club é interativo (dá para transpor) e costuma vir em dados/atributos da página,
# não no texto; o capotraste vem no texto. Procura em JSON/atributos antes do texto visível.
_KEY_DATA_RES = (
    re.compile(r"""["'](?:tom|key|tone|songKey|originalKey|cifra_tom)["']\s*:\s*["']([A-G][#b]?m?)["']""", re.IGNORECASE),
    re.compile(r"""data-(?:tom|key|tone)\s*=\s*["']([A-G][#b]?m?)["']""", re.IGNORECASE),
)
_SHAPE_DATA_RE = re.compile(r"""["'](?:forma|shape|shapeKey|tomForma)["']\s*:\s*["']([A-G][#b]?m?)["']""", re.IGNORECASE)


def _key_name(value: str) -> str:
    return value[0].upper() + value[1:]


def extract_sheet_metadata(html: str | None) -> dict:
    """Lê 'Tom: D (com forma de C)' e 'Capotraste: 2ª casa' da página (fora do <pre>)."""
    if not html:
        return {}
    import html as html_lib
    text = html_lib.unescape(_TAG_RE.sub(" ", _SCRIPT_RE.sub(" ", html)))
    text = re.sub(r"\s+", " ", text)
    meta = {}
    key_match = _KEY_RE.search(text)
    if key_match:
        meta["key"] = _key_name(key_match.group(1))
        if key_match.group(2):
            meta["shape_key"] = _key_name(key_match.group(2))
    else:
        for pattern in _KEY_DATA_RES:
            data_match = pattern.search(html)
            if data_match:
                meta["key"] = _key_name(data_match.group(1))
                break
        shape_match = _SHAPE_DATA_RE.search(html)
        if shape_match:
            meta["shape_key"] = _key_name(shape_match.group(1))
    capo_match = _CAPO_RE.search(text)
    if capo_match and 0 < int(capo_match.group(1)) <= 12:
        meta["capo"] = int(capo_match.group(1))
    if "key" not in meta:
        # Diagnóstico: trecho em volta de "Tom" para ajustar o leitor se o HTML do site mudar.
        around = [html[max(0, m.start() - 120):m.end() + 160].replace("\n", " ")
                  for m in re.finditer(r"\btom\b", html, re.IGNORECASE)][:4]
        logger.warning("sheet_key_not_found capo=%s snippets=%r", meta.get("capo"), around)
    return meta


class ScraperApiHttpClient:
    """Cliente HTTP que roteia requisições pelo ScraperAPI para contornar bloqueios de IP de datacenter."""

    BASE_URL = "https://api.scraperapi.com/"
    SEARCH_URL = "https://api.scraperapi.com/structured/google/search"

    # A documentação do ScraperAPI recomenda 60-70s: ele tenta vários proxies antes de responder.
    # Com 20s a requisição era cortada antes do sucesso e a busca caía na IA.
    DEFAULT_TIMEOUT_SECONDS = 70.0
    supports_render = True

    def __init__(self, api_key: str, timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS):
        self._api_key = api_key
        self._timeout_seconds = timeout_seconds
        self._client = httpx.Client(timeout=timeout_seconds, follow_redirects=True)

    def get_text(self, url: str, *, allowed_hosts: tuple[str, ...], allowed_content_types=("text/html",),
                 render: bool = False, timeout_seconds: float | None = None) -> tuple[str, str]:
        # O Cifra Club entrega a cifra no HTML inicial (<pre>), então a primeira tentativa é sem
        # render (mais rápida e mais barata). render=true (JavaScript) fica como segunda tentativa.
        # country_code=br usa proxies brasileiros (melhor taxa de sucesso em sites .com.br).
        params = f"api_key={self._api_key}&url={quote_plus(url)}&country_code=br"
        if render:
            params += "&render=true&wait=3000"
        timeout = max(5.0, min(self._timeout_seconds, timeout_seconds or self._timeout_seconds))
        started = time.monotonic()
        try:
            response = self._client.get(f"{self.BASE_URL}?{params}", timeout=timeout)
        except httpx.TimeoutException as error:
            logger.warning("scraper_api_timeout url=%s render=%s after=%.1fs", url, render, time.monotonic() - started)
            raise MusicSourceTimeout("ScraperAPI timeout") from error
        except httpx.HTTPError as error:
            raise MusicSourceUnavailable("ScraperAPI indisponível") from error
        logger.info("scraper_api_response url=%s render=%s status=%d after=%.1fs",
                    url, render, response.status_code, time.monotonic() - started)
        if response.status_code == 403:
            raise MusicSourceUnavailable("ScraperAPI bloqueou a requisição (chave inválida ou sem créditos)")
        if response.status_code != 200:
            raise MusicSourceUnavailable(f"ScraperAPI retornou status {response.status_code}")
        content = response.content
        if len(content) > 1_500_000:
            raise MusicSourceInvalid("Conteúdo da fonte excede o limite")
        return content.decode(response.encoding or "utf-8", errors="replace"), url

    def google_search(self, query: str, max_results: int = 5) -> list | None:
        """Busca no Google via ScraperAPI, substituindo o DuckDuckGo bloqueado."""
        try:
            response = self._client.get(
                self.SEARCH_URL,
                params={"api_key": self._api_key, "query": query, "num": max_results, "country_code": "br"},
            )
            if response.status_code != 200:
                logger.warning("scraper_api_search_status=%d query=%r", response.status_code, query)
                return None
            data = response.json()
            results = [
                {"href": item.get("link"), "title": item.get("title"), "body": item.get("snippet")}
                for item in data.get("organic_results", [])
                if item.get("link")
            ]
            logger.info("scraper_api_search_results query=%r count=%d", query, len(results))
            return results
        except Exception as error:  # noqa: BLE001
            logger.warning("scraper_api_search_failed=%s", error.__class__.__name__)
            return None


def slugify(texto: str | None) -> str:
    sem_acento = unicodedata.normalize("NFKD", texto or "").encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", "-", sem_acento.casefold()).strip("-")


def direct_url(name: str, titulo: str, artista: str | None) -> str | None:
    artist_slug, song_slug = slugify(artista), slugify(titulo)
    if not artist_slug or not song_slug:
        return None
    if name == "simplificacifras":
        return f"https://www.simplificacifras.com.br/cifras/{artist_slug}/{song_slug}"
    return f"https://www.cifraclub.com.br/{artist_slug}/{song_slug}/"


RENDER_RETRY_MIN_SECONDS = 25
# Quanto esperar pela versão simplificada antes de pedir também a principal em paralelo.
CIFRACLUB_HEDGE_SECONDS = 4.0


def _fetch_page(url: str, http_client, name: str, hosts: tuple[str, ...], include_article: bool,
                deadline: float | None = None, allow_render: bool = True, render_only: bool = False) -> tuple[str | None, dict]:
    supports_render = getattr(http_client, "supports_render", False)
    if render_only and not supports_render:
        return None, {}
    attempts = (True,) if render_only else (False, True) if supports_render and allow_render else (False,)
    # Página carregou mas sem cifra (ex.: redirecionou para a página do artista): conta como "não achou".
    no_sheet = False
    for render in attempts:
        remaining = None if deadline is None else deadline - time.monotonic()
        if render and remaining is not None and remaining < RENDER_RETRY_MIN_SECONDS:
            logger.info("%s_render_retry_skipped url=%s remaining=%.1fs", name, url, remaining)
            return None, ({"not_found": True} if no_sheet else {})
        kwargs = {"render": render, "timeout_seconds": remaining} if supports_render else {}
        try:
            html, _final_url = http_client.get_text(url, allowed_hosts=hosts, allowed_content_types=("text/html",), **kwargs)
        except MusicSourceError as error:
            logger.warning("%s_fetch_failed=%s url=%s render=%s", name, error.__class__.__name__, url, render)
            if isinstance(error, (MusicSourceUnavailable,)) and "status 404" in str(error):
                return None, {"not_found": True, "http_404": True}  # página não existe: não adianta renderizar
            continue
        sheet = extract_chord_sheet(html, include_article=include_article)
        if sheet:
            meta = extract_sheet_metadata(html)
            logger.info("%s_extract_ok url=%s render=%s sheet_len=%d meta=%s", name, url, render, len(sheet), meta)
            # Amostra do texto (com caracteres invisíveis escapados) para diagnosticar cifras que saem erradas.
            logger.info("%s_sheet_sample url=%s sample=%a", name, url, sheet[:400])
            return sheet, meta
        preview = (html or "")[:300].replace("\n", " ")
        logger.warning("%s_extract_empty url=%s render=%s html_len=%d html_preview=%r", name, url, render, len(html or ""), preview)
        no_sheet = True
    return None, ({"not_found": True} if no_sheet else {})


def simplified_url(url: str | None) -> str | None:
    """Endereço da versão simplificada no Cifra Club (".../musica/simplificada.html").

    Só para a página principal da música (termina em "/"); páginas de variação (.html) ficam como estão.
    """
    if not url:
        return None
    parsed = urlparse(url)
    if (parsed.hostname or "").casefold() not in CIFRACLUB_HOSTS or not parsed.path.endswith("/"):
        return None
    if len([segment for segment in parsed.path.split("/") if segment]) != 2:
        return None
    return f"https://www.cifraclub.com.br{parsed.path}simplificada.html"


def _fetch_cifraclub(url: str, client, deadline: float | None = None,
                     allow_render: bool = True) -> tuple[str | None, dict, str]:
    """Abre a música no Cifra Club preferindo a versão simplificada.

    1) .../simplificada.html, só no modo rápido (sem render): acordes mais fáceis, padrão do ROUDY.
    2) Se não existir (404) ou vier sem cifra, a versão principal, como antes.
    Devolve (cifra, metadados, endereço usado).
    """
    simple = simplified_url(url)
    if not simple:
        sheet, meta = _fetch_page(url, client, "cifraclub", CIFRACLUB_HOSTS, False, deadline, allow_render=allow_render)
        return sheet, meta, url
    # Thiago, 07/12/2026: salvar música achada na web demorava. Se a simplificada não responde em
    # poucos segundos, a principal já é pedida em paralelo (sem render, 1 crédito do ScraperAPI),
    # em vez de esperar a simplificada terminar para só então começar a principal.
    pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="cifraclub")
    try:
        simple_future = pool.submit(_fetch_page, simple, client, "cifraclub", CIFRACLUB_HOSTS, False, deadline, False)
        main_future = None
        try:
            sheet, meta = simple_future.result(timeout=CIFRACLUB_HEDGE_SECONDS)
        except FutureTimeout:
            logger.info("cifraclub_hedge_main_started url=%s after=%.1fs", url, CIFRACLUB_HEDGE_SECONDS)
            main_future = pool.submit(_fetch_page, url, client, "cifraclub", CIFRACLUB_HOSTS, False, deadline, False)
            sheet, meta = simple_future.result()
        if sheet:
            logger.info("cifraclub_simplified_used url=%s", simple)
            return sheet, meta, simple
        logger.info("cifraclub_simplified_missing url=%s", simple)
        if deadline is not None and time.monotonic() >= deadline:
            return None, meta, url
        if main_future is not None:
            sheet, meta = main_future.result()
            if sheet or meta.get("http_404") or not allow_render:
                return sheet, meta, url
            # Sem cifra no HTML: só falta a tentativa com render (JavaScript), como antes.
            sheet, meta = _fetch_page(url, client, "cifraclub", CIFRACLUB_HOSTS, False, deadline,
                                      allow_render=True, render_only=True)
            return sheet, meta, url
    finally:
        pool.shutdown(wait=False)
    sheet, meta = _fetch_page(url, client, "cifraclub", CIFRACLUB_HOSTS, False, deadline, allow_render=allow_render)
    return sheet, meta, url


_NON_SHEET_PATHS = ("/letra", "/imprimir", "/videoaulas", "/tabs", "/partitura", "/playlist")


def _candidate_urls(results, hosts: tuple[str, ...], titulo: str | None = None, limit: int = 2) -> list[str]:
    """URLs de cifra nos resultados, da mais provável para a menos provável.

    Descarta páginas que não têm cifra (letra, impressão, videoaula) e coloca primeiro a URL cujo
    slug da música é exatamente o título buscado, para não pegar um medley ("e-tudo-sobre-voce-ser-mudado")
    antes da música certa ("e-tudo-sobre-voce").
    """
    song_slug = slugify(titulo)
    ranked = []
    for index, item in enumerate(results):
        url = str(item.get("href") or "")
        parsed = urlparse(url)
        if (parsed.hostname or "").casefold() not in hosts:
            continue
        path = parsed.path.rstrip("/").casefold()
        if not path or any(marker in path for marker in _NON_SHEET_PATHS):
            continue
        segments = [segment for segment in path.split("/") if segment]
        if len(segments) < 2:  # página do artista, não da música
            continue
        last = segments[-1].removesuffix(".html")
        score = 0 if song_slug and last == song_slug else 1 if song_slug and song_slug in last else 2
        ranked.append((score, index, url))
    unique = list(dict.fromkeys(url for _score, _index, url in sorted(ranked)))
    return unique[:limit]


def _first_url(results, hosts: tuple[str, ...], titulo: str | None = None) -> str | None:
    urls = _candidate_urls(results, hosts, titulo, limit=1)
    return urls[0] if urls else None


def _ddg_search(query: str) -> list | None:
    try:
        from duckduckgo_search import DDGS

        with DDGS(timeout=TIMEOUT_SECONDS) as ddgs:
            results = ddgs.text(query, region="br-pt", max_results=MAX_RESULTS) or []
    except Exception as error:  # noqa: BLE001 - a busca é opcional
        logger.warning("web_search_failed=%s", error.__class__.__name__)
        return None
    logger.info("web_search_results query=%r hosts=%s", query,
                [urlparse(str(item.get("href") or "")).hostname for item in results])
    return results


_NON_SONG_SLUGS = {"discografia", "fotos", "videos", "letras", "musicas", "playlists"}
# Versões alternativas ficam por último: prefere a versão principal da música.
_FUZZY_MIN_RATIO = 0.9
_VARIANT_WORDS = ("ao-vivo", "acustico", "playback", "instrumental", "versao", "medley", "remix", "live")


def _artist_song_url(titulo: str, artista: str, client, deadline: float | None = None) -> str | None:
    """URL da música na lista do artista no Cifra Club quando o nome dela tem complemento.

    Ex.: título "A Boa Parte" -> /nivea-soares/a-boa-parte-part-florianopolis-house-of-prayer/.
    Compara pelo endereço e pelo título visível do link (o endereço pode ter erro de digitação:
    "Que Se Abram Os Céus" fica em /que-se-abra-os-ceus/). Aceita igual ou "<título>-..."; sem isso,
    um endereço quase igual (>= 90%). Entre vários, prefere a versão principal e depois o mais curto.
    """
    artist_slug, song_slug = slugify(artista), slugify(titulo)
    if not artist_slug or not song_slug:
        return None
    list_url = f"https://www.cifraclub.com.br/{artist_slug}/musicas.html"
    kwargs = {}
    if getattr(client, "supports_render", False):
        kwargs = {"render": False, "timeout_seconds": None if deadline is None else deadline - time.monotonic()}
    try:
        html, _final = client.get_text(list_url, allowed_hosts=CIFRACLUB_HOSTS, allowed_content_types=("text/html",), **kwargs)
    except Exception as error:  # noqa: BLE001 - a lista do artista é só uma tentativa extra
        logger.warning("cifraclub_artist_list_failed=%s url=%s", error.__class__.__name__, list_url)
        return None
    # Cada link da lista: (slug do endereço, título visível). O título visível é o mais confiável:
    # o endereço às vezes tem erro de digitação do próprio Cifra Club ("que-se-abra-os-ceus").
    link_re = re.compile(
        rf"""<a\b[^>]*href=["'](?:https?://(?:www\.)?cifraclub\.com\.br)?/{re.escape(artist_slug)}/([a-z0-9-]+)/?["'#?][^>]*>(.*?)</a>""",
        re.IGNORECASE | re.DOTALL,
    )
    links: dict[str, set[str]] = {}
    for slug, text in link_re.findall(html or ""):
        if slug in _NON_SONG_SLUGS:
            continue
        links.setdefault(slug, set()).add(slugify(_TAG_RE.sub(" ", text)))

    def starts_like(value: str) -> bool:
        return value == song_slug or value.startswith(song_slug + "-")

    matches = [slug for slug, texts in links.items() if starts_like(slug) or any(starts_like(text) for text in texts)]
    if not matches:
        # Último recurso: endereço quase igual ao título (comparando só o começo, para aceitar "-part-...").
        def similarity(slug: str) -> float:
            return max(SequenceMatcher(None, song_slug, slug).ratio(),
                       SequenceMatcher(None, song_slug, slug[:len(song_slug)]).ratio())
        matches = [slug for slug in links if similarity(slug) >= _FUZZY_MIN_RATIO]
    if not matches:
        logger.info("cifraclub_artist_list_no_match artist=%s song=%s songs=%d", artist_slug, song_slug, len(links))
        return None

    def exact(slug: str) -> bool:
        return slug == song_slug or song_slug in links[slug]

    best = min(matches, key=lambda slug: (not exact(slug), any(word in slug for word in _VARIANT_WORDS), len(slug), slug))
    logger.info("cifraclub_artist_list_match artist=%s song=%s match=%s", artist_slug, song_slug, best)
    return f"https://www.cifraclub.com.br/{artist_slug}/{best}/"


CIFRACLUB_SEARCH_URL = "https://solr.sscdn.co/cc/c7/"
CIFRACLUB_SEARCH_HOSTS = ("solr.sscdn.co",)
CIFRACLUB_SEARCH_TIMEOUT_SECONDS = 3.0
# Desde 21/12/2026 a pesquisa direta responde 400 para o servidor do Railway e tudo depende do ScraperAPI,
# que às vezes leva mais de 10s. O app espera 20s: o desvio pode usar quase todo esse tempo.
CIFRACLUB_SEARCH_BUDGET_SECONDS = 18.0
CIFRACLUB_SEARCH_PROXY_TIMEOUT_SECONDS = 17
CIFRACLUB_SEARCH_HEADERS = {
    "Accept": "application/json, text/javascript, */*; q=0.01",
    "User-Agent": ("Mozilla/5.0 (Linux; Android 14; SM-A145M) AppleWebKit/537.36 (KHTML, like Gecko) "
                   "Chrome/131.0.0.0 Mobile Safari/537.36"),
    "Referer": "https://www.cifraclub.com.br/",
    "Origin": "https://www.cifraclub.com.br",
    "Accept-Language": "pt-BR,pt;q=0.9",
}
CIFRACLUB_SEARCH_CACHE_SECONDS = 600
CIFRACLUB_SEARCH_CACHE_MAX = 300
_search_cache: dict[str, tuple[float, list]] = {}
# 22/12/2026: o 400 vem do próprio mecanismo de pesquisa do Cifra Club (SolrException) para certos nomes.
# Não é bloqueio: o ScraperAPI recebe o mesmo erro e só gastava 17s. Quem chamou lê isto e tenta outro texto.
search_state = threading.local()


def _solr_error(body: str, query: str) -> str | None:
    """Mensagem do erro do Solr, sem o texto pesquisado; None se não for erro do Solr."""
    if "SolrException" not in str(body or ""):
        return None
    try:
        error = json.loads(body, strict=False).get("error") or {}
        message = str(error.get("msg") or error.get("metadata") or "")
    except (ValueError, AttributeError):
        message = str(body)
    for word in sorted({query, *query.split()}, key=len, reverse=True):
        if len(word) >= 3:
            message = re.sub(re.escape(word), "*", message, flags=re.IGNORECASE)
    return " ".join(message.split())[:220] or "SolrException"
_search_cache_lock = threading.Lock()


def _search_words(query: str) -> str:
    """Só letras e números: na pesquisa do Cifra Club, "+", ":", "(" etc. são comandos, não texto
    ("Tu és + Águas purificadoras" precisa virar "Tu és Águas purificadoras")."""
    return " ".join(re.sub(r"[^\w\s'-]|(?<!\w)[-']|[-'](?!\w)|_", " ", str(query or "")).split())


@dataclass(frozen=True)
class SiteSearchResult:
    """Resultado da busca interna do Cifra Club: url quando achou; ok=False quando a busca em si
    falhou (rede/bloqueio). missing=True só quando a busca respondeu e nenhuma música dela tem a ver
    com o que foi digitado (aí não vale gastar tempo nem créditos com as outras tentativas)."""
    ok: bool
    url: str | None = None
    artist: str | None = None
    title: str | None = None
    missing: bool = False


def _remove_slug_words(text: str, part: str) -> str | None:
    """Tira "part" de "text" quando aparece como palavras inteiras (início, meio ou fim)."""
    if not part or not text:
        return None
    padded = f"-{text}-"
    if f"-{part}-" not in padded:
        return None
    return padded.replace(f"-{part}-", "-", 1).strip("-") or None


def _title_matches_without_artist(doc: dict, query_slug: str) -> bool:
    for artist in {str(doc.get("dns") or ""), slugify(doc.get("art"))}:
        rest = _remove_slug_words(query_slug, artist)
        if rest and any(name == rest or name.startswith(rest + "-")
                        for name in (slugify(doc.get("txt")), str(doc.get("url")))):
            return True
    return False


def _related_to_query(docs: list, titulo: str) -> bool:
    """Alguma música da busca do Cifra Club tem palavra do que foi digitado (com 3+ letras)?"""
    words = {word for word in slugify(titulo).split("-") if len(word) >= 3}
    for doc in docs:
        if not isinstance(doc, dict) or str(doc.get("tipo", "2")) != "2":
            continue
        if words & set(slugify(doc.get("txt")).split("-")):
            return True
    return False


def _pick_cifraclub_doc(docs: list, titulo: str, artista: str | None) -> dict | None:
    """Escolhe a música certa entre os resultados da busca do Cifra Club.

    Exige o título igual (ou "<título>-..." como "a-boa-parte-part-..."). Com artista, exige o
    artista também; sem artista, fica com o mais popular (a própria ordem da busca).
    """
    song_slug, artist_slug = slugify(titulo), slugify(artista)
    if not song_slug:
        return None
    songs = [doc for doc in docs if isinstance(doc, dict) and doc.get("dns") and doc.get("url")
             and str(doc.get("tipo", "2")) == "2"]

    def title_ok(doc) -> bool:
        names = {slugify(doc.get("txt")), str(doc.get("url"))}
        return any(name == song_slug or name.startswith(song_slug + "-") for name in names)

    def artist_ok(doc) -> bool:
        if not artist_slug:
            return True
        names = {str(doc.get("dns")), slugify(doc.get("art"))}
        return artist_slug in names or any(
            SequenceMatcher(None, artist_slug, name).ratio() >= 0.85 for name in names)

    matches = [doc for doc in songs if title_ok(doc) and artist_ok(doc)]
    if not matches and not artist_slug:
        # Nome e artista digitados juntos no mesmo campo ("Oceanos ana nobrega"): tira o artista
        # do texto e compara o resto com o título ("oceanos" -> "Oceanos (Oceans)").
        matches = [doc for doc in songs if _title_matches_without_artist(doc, song_slug)]
    if not matches:
        return None
    exact = [doc for doc in matches if slugify(doc.get("txt")) == song_slug or doc.get("url") == song_slug]
    main = [doc for doc in (exact or matches) if not any(word in str(doc.get("url")) for word in _VARIANT_WORDS)]
    return (main or exact or matches)[0]


def _parse_search_documents(body: str) -> list | None:
    try:
        text = body.strip()
        if not text.startswith("{"):  # JSONP: callback({...})
            text = text[text.find("{"):text.rfind("}") + 1]
        # strict=False: um título com quebra de linha ou tabulação não pode derrubar a busca inteira.
        docs = (json.loads(text, strict=False).get("response") or {}).get("docs") or []
    except (ValueError, AttributeError):
        return None
    return docs if isinstance(docs, list) else None


def cifraclub_search_documents(titulo: str, artista: str | None = None, http_client=None,
                               *, direct: bool = True, proxy: bool = True,
                               proxy_timeout: float = CIFRACLUB_SEARCH_PROXY_TIMEOUT_SECONDS,
                               phrase: bool = False, label: str = "", extra: str = "") -> list | None:
    """Search metadata only; no sheet downloads or model generation while typing."""
    search_state.solr_rejected = False
    search_state.solr_message = ""
    query = _search_words(" ".join(part for part in (titulo, artista) if part))
    if phrase and query:
        query = f'"{query}"'
    if not query:
        return []
    cache_key = query.casefold()
    with _search_cache_lock:
        cached = _search_cache.get(cache_key)
        if cached and cached[0] > time.monotonic():
            return cached[1]
    url = f"{CIFRACLUB_SEARCH_URL}?q={quote_plus(query)}{extra}"
    docs, started = None, time.monotonic()

    def failed(step: str, reason: str) -> None:
        logger.warning("cifraclub_search_%s_failed=%s", step, reason)
        search_diagnostics.record(f"cifraclub_{step}", reason, time.monotonic() - started)

    if direct:
        try:
            response = httpx.get(url, timeout=CIFRACLUB_SEARCH_TIMEOUT_SECONDS, headers=CIFRACLUB_SEARCH_HEADERS)
            if response.status_code != 200:
                solr = _solr_error(response.text, query.strip('"'))
                if solr:
                    search_state.solr_rejected = True
                    search_state.solr_message = solr
                    failed("direct" + label, f"solr {response.status_code}: {solr}")
                else:
                    hint = " ".join(str(response.text or "")[:160].replace(query, "*").split())[:100]
                    failed("direct" + label, f"status {response.status_code}" + (f": {hint}" if hint else ""))
            else:
                docs = _parse_search_documents(response.text)
                if docs is None:
                    failed("direct", "resposta invalida")
        except httpx.HTTPError as error:
            failed("direct", error.__class__.__name__)
    if docs is not None:
        search_diagnostics.success("cifraclub_direct" + label)
    elif proxy and not search_state.solr_rejected and getattr(http_client, "supports_render", False):
        started = time.monotonic()
        try:
            body, _final = http_client.get_text(url, allowed_hosts=CIFRACLUB_SEARCH_HOSTS,
                                                allowed_content_types=("application/json", "text/plain"),
                                                render=False, timeout_seconds=proxy_timeout)
            docs = _parse_search_documents(body)
            if docs is None:
                failed("proxy", "resposta invalida")
            else:
                search_diagnostics.success("cifraclub_proxy", time.monotonic() - started)
        except Exception as error:  # noqa: BLE001 - a busca é um atalho; sem ela segue o fluxo antigo
            # Só a classe e, se houver, o status: a mensagem pode trazer o endereço com a chave.
            status = re.search(r"status (\d{3})", str(error))
            failed("proxy", error.__class__.__name__ + (f" {status[1]}" if status else ""))
    if docs is None:
        return None
    logger.info("cifraclub_search_documents query=%r docs=%d after=%.2fs", query, len(docs), time.monotonic() - started)
    with _search_cache_lock:
        if len(_search_cache) >= CIFRACLUB_SEARCH_CACHE_MAX:
            _search_cache.clear()
        _search_cache[cache_key] = (time.monotonic() + CIFRACLUB_SEARCH_CACHE_SECONDS, docs)
    return docs


def cifraclub_site_search(titulo: str, artista: str | None = None, http_client=None) -> SiteSearchResult:
    """Busca a música na pesquisa interna do Cifra Club (a mesma da caixa de busca do site).

    Responde em milissegundos com o endereço exato (artista/música) e funciona só com o nome da
    música. Tenta direto e, se a rede bloquear, pelo ScraperAPI (sem render).
    """
    query = " ".join(part for part in (titulo, artista) if part).strip()
    if not query:
        return SiteSearchResult(ok=False)
    started = time.monotonic()
    docs = cifraclub_search_documents(titulo, artista, http_client)
    if docs is None:
        return SiteSearchResult(ok=False)
    doc = _pick_cifraclub_doc(docs, titulo, artista)
    logger.info("cifraclub_search query=%r docs=%d match=%s after=%.2fs", query, len(docs),
                f"{doc['dns']}/{doc['url']}" if doc else None, time.monotonic() - started)
    if not doc:
        # Achou músicas parecidas mas nenhuma bateu: não dá para afirmar que não existe, então o
        # fluxo segue para as outras tentativas. Só para cedo quando nada tem a ver com a busca.
        return SiteSearchResult(ok=True, missing=not _related_to_query(docs, titulo))
    return SiteSearchResult(ok=True, url=f"https://www.cifraclub.com.br/{doc['dns']}/{doc['url']}/",
                            artist=str(doc.get("art") or "").strip()[:160] or None,
                            title=str(doc.get("txt") or "").strip()[:160] or None)


def _find(titulo: str, artista: str | None, http_client, search_fn=None,
          budget_seconds: float | None = None, allow_search: bool = True,
          site_search=None) -> tuple[ChordSheetHit | None, list]:
    client = http_client or SafeMusicSourceHttpClient(timeout_seconds=TIMEOUT_SECONDS)
    _search = search_fn or _ddg_search
    deadline = time.monotonic() + budget_seconds if budget_seconds else None

    def out_of_time(step: str) -> bool:
        if deadline is not None and time.monotonic() >= deadline:
            logger.warning("web_search_budget_exhausted step=%s budget=%ss", step, budget_seconds)
            return True
        return False

    # 0) Busca interna do Cifra Club: acha o endereço exato pelo nome (inclusive sem artista).
    #    Se a busca responde que a música não existe lá, não perde tempo com render nem Google.
    confirmed_missing = False
    if site_search is not None and not out_of_time("site_search:cifraclub"):
        found = site_search(titulo, artista, client)
        if found.ok and found.url:
            sheet, meta, used_url = _fetch_cifraclub(found.url, client, deadline)
            if sheet:
                return ChordSheetHit(sheet, used_url, "cifraclub", artist=found.artist, title=found.title, **meta), []
        elif found.ok and found.missing:
            confirmed_missing = True
            logger.info("cifraclub_search_not_found titulo=%r artista=%r", titulo, artista)

    # 1) Cifra Club direto, só no modo rápido (sem render). O modo render pode levar ~60s e, se a página
    #    não tem cifra (ex.: só existe /letra/), consumia o tempo todo antes de olhar a lista do artista.
    if out_of_time("direct:cifraclub"):
        return None, []
    cifraclub_url = direct_url("cifraclub", titulo, artista)
    cifraclub_missing = cifraclub_404 = False
    if cifraclub_url and confirmed_missing:
        cifraclub_url = None  # a busca do próprio site já disse que não existe
    if cifraclub_url:
        sheet, meta, used_url = _fetch_cifraclub(cifraclub_url, client, deadline, allow_render=False)
        if sheet:
            return ChordSheetHit(sheet, used_url, "cifraclub", **meta), []
        cifraclub_missing, cifraclub_404 = bool(meta.get("not_found")), bool(meta.get("http_404"))

    # 2) Endereço direto não existe ou não tem cifra (ex.: "a-boa-parte-part-florianopolis-house-of-prayer",
    #    "maranata-lagrimas-de-fogo-pot-pourri"): abre UMA vez a lista de músicas do artista.
    if artista and cifraclub_missing and not out_of_time("artist_list:cifraclub"):
        url = _artist_song_url(titulo, artista, client, deadline)
        if url and not out_of_time("artist_song:cifraclub"):
            sheet, meta, used_url = _fetch_cifraclub(url, client, deadline)
            if sheet:
                return ChordSheetHit(sheet, used_url, "cifraclub", **meta), []

    # 3) Outras fontes pelo endereço direto (como antes).
    for name, hosts, include_article in PAGE_SOURCES:
        if name == "cifraclub":
            continue
        if out_of_time(f"direct:{name}"):
            return None, []
        url = direct_url(name, titulo, artista)
        sheet, meta = _fetch_page(url, client, name, hosts, include_article, deadline) if url else (None, {})
        if sheet:
            return ChordSheetHit(sheet, url, name, **meta), []

    # 4) Último recurso no Cifra Club: a página direta existia (não era 404) -> tenta com render se sobrar tempo.
    if (cifraclub_url and not cifraclub_404 and getattr(client, "supports_render", False)
            and not out_of_time("direct_render:cifraclub")):
        remaining = None if deadline is None else deadline - time.monotonic()
        if remaining is None or remaining >= RENDER_RETRY_MIN_SECONDS:
            try:
                html, _final = client.get_text(cifraclub_url, allowed_hosts=CIFRACLUB_HOSTS, allowed_content_types=("text/html",),
                                               render=True, timeout_seconds=remaining)
                sheet = extract_chord_sheet(html, include_article=False)
                if sheet:
                    return ChordSheetHit(sheet, cifraclub_url, "cifraclub", **extract_sheet_metadata(html)), []
            except MusicSourceError as error:
                logger.warning("cifraclub_render_failed=%s url=%s", error.__class__.__name__, cifraclub_url)

    all_results = []
    if not allow_search or confirmed_missing:
        logger.info("web_search_skipped reason=%s", "cifraclub_confirmed_missing" if confirmed_missing else "search_fallback_disabled")
        return None, all_results
    for name, hosts, include_article in PAGE_SOURCES:
        if out_of_time(f"search:{name}"):
            break
        query = " ".join(part for part in (titulo, artista, "cifra", f"site:{SITE_DOMAINS[name]}") if part)
        results = _search(query)
        if results is None:
            continue
        all_results.extend(results)
        urls = [url for url in _candidate_urls(results, hosts, titulo) if url != direct_url(name, titulo, artista)]
        if not urls:
            logger.warning("%s_no_url_in_results query=%r", name, query)
            continue
        for url in urls:
            if out_of_time(f"fetch:{name}"):
                return None, all_results
            if name == "cifraclub":
                sheet, meta, used_url = _fetch_cifraclub(url, client, deadline)
            else:
                sheet, meta, used_url = (*_fetch_page(url, client, name, hosts, include_article, deadline), url)
            if sheet:
                return ChordSheetHit(sheet, used_url, name, **meta), all_results
    return None, all_results


def find_chord_sheet(titulo: str, artista: str | None = None, http_client=None, search_fn=None) -> ChordSheetHit | None:
    """Procura a cifra: URL direta do simplificacifras, URL direta do Cifra Club e depois busca por site."""
    return _find(titulo, artista, http_client, search_fn)[0]


def _snippets(results: list) -> str | None:
    snippets = []
    for item in results:
        title = str(item.get("title") or "").strip()
        body = str(item.get("body") or "").strip()[:MAX_SNIPPET_CHARS]
        if title or body:
            snippets.append(f"- {title}: {body}")
    return "\n".join(snippets) or None


def search_chord_context(titulo: str, artista: str | None = None, http_client=None, search_fn=None) -> str | None:
    """Devolve a cifra encontrada por find_chord_sheet ou, se não houver, os trechos da busca.

    Falhas retornam None para não interromper a geração.
    """
    hit, results = _find(titulo, artista, http_client, search_fn)
    if hit:
        return hit.content
    return _snippets(results)


# Orçamento total da busca web por requisição. Somado ao DeepSeek (DEEPSEEK_TIMEOUT_SECONDS=90),
# precisa caber no timeout do gunicorn (180s no Dockerfile/Procfile).
WEB_SEARCH_BUDGET_SECONDS = 45


def make_web_searchers(scraper_api_key: str | None, *, http_client=None, search_fn=None,
                       budget_seconds: float | None = WEB_SEARCH_BUDGET_SECONDS, allow_search: bool = True,
                       site_search=None):
    """Retorna (sheet_finder, chord_context_searcher) que compartilham UMA busca por música.

    Com SCRAPER_API_KEY, usa o ScraperAPI como proxy (contorna bloqueio de IP de datacenter no
    Railway). Sem chave, usa acesso direto + DuckDuckGo.

    Antes, quando sheet_finder não achava a cifra, o chord_context_searcher refazia exatamente as
    mesmas requisições (até 12 chamadas render=true ao ScraperAPI numa única busca). Agora o
    resultado de _find é memorizado por (título, artista) e reaproveitado pelas duas funções.
    """
    if http_client is None:
        # Cliente real (produção): usa a busca interna do Cifra Club. Testes injetam a sua.
        site_search = site_search or cifraclub_site_search
    if http_client is None and scraper_api_key:
        client = ScraperApiHttpClient(scraper_api_key)
        http_client, search_fn = client, search_fn or client.google_search
    memo: dict[tuple[str, str | None], tuple[ChordSheetHit | None, list]] = {}

    def lookup(titulo: str, artista: str | None = None):
        key = (titulo, artista)
        if key not in memo:
            memo[key] = _find(titulo, artista, http_client, search_fn, budget_seconds=budget_seconds,
                              allow_search=allow_search, site_search=site_search)
            hit = memo[key][0]
            if hit:
                logger.info("chord_sheet_found source=%s url=%s chars=%d", hit.source_name, hit.url, len(hit.content))
            else:
                logger.warning("chord_sheet_not_found titulo=%r artista=%r search_results=%d",
                               titulo, artista, len(memo[key][1]))
        return memo[key]

    def sheet_finder(titulo: str, artista: str | None = None) -> ChordSheetHit | None:
        return lookup(titulo, artista)[0]

    def context_searcher(titulo: str, artista: str | None = None) -> str | None:
        hit, results = lookup(titulo, artista)
        return hit.content if hit else _snippets(results)

    return sheet_finder, context_searcher
