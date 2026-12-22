"""Adapter connecting the existing Cifra Club acquisition path to song discovery."""
from __future__ import annotations

import re
import time
from datetime import datetime, timezone
from difflib import SequenceMatcher

from .music_sources import (
    MusicSourceCandidate, MusicSourceInvalid, MusicSourceResult,
    MusicSourceUnavailable, SafeMusicSourceHttpClient,
)
from . import search_diagnostics, web_search


class CifraClubMusicSourceProvider:
    provider_id = "cifraclub"
    source_name = "Cifra Club"
    allowed_hosts = web_search.CIFRACLUB_HOSTS

    def __init__(self, *, scraper_api_key="", http_client=None, search_documents=None):
        self.client = http_client or (
            web_search.ScraperApiHttpClient(scraper_api_key)
            if scraper_api_key else SafeMusicSourceHttpClient()
        )
        self.search_documents = search_documents or web_search.cifraclub_search_documents

    @staticmethod
    def _source_id(artist, song):
        if not all(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,199}", str(part or "")) for part in (artist, song)):
            raise MusicSourceInvalid("Identidade da música inválida")
        return f"{artist}/{song}"

    @staticmethod
    def _shorter_title(title):
        """Pedaço mais marcante do nome, para a segunda tentativa: "Tu és / Águas purificadoras" vira
        "Águas purificadoras"; sem separador, tira as palavras curtas."""
        parts = [web_search._search_words(part) for part in re.split(r"\s*[/+|&]\s*|\s+[-–—]\s+", str(title or ""))]
        parts = [part for part in parts if part]
        if len(parts) < 2:
            parts = [" ".join(word for word in web_search._search_words(title).split() if len(word) >= 4)]
        best = max(parts, key=len, default="")
        return best if len(best) >= 4 and best.casefold() != web_search._search_words(title).casefold() else ""

    def _documents(self, title, artist):
        """Nome completo; se a pesquisa falhar, só o pedaço marcante; por último, pelo ScraperAPI.
        Os resultados do pedaço ainda passam pela comparação com o nome completo."""
        shorter = self._shorter_title(title)
        if self.search_documents is not web_search.cifraclub_search_documents:
            docs = self.search_documents(title, artist, self.client)
            return self.search_documents(shorter, artist, self.client) if docs is None and shorter else docs
        search = web_search.cifraclub_search_documents
        started = time.monotonic()
        docs = search(title, artist, self.client, proxy=False)
        if docs is not None:
            return docs
        if "cannot find model" in getattr(web_search.search_state, "solr_message", ""):
            # 22/12/2026: a pesquisa do Cifra Club tenta reordenar os resultados com um modelo que sumiu
            # do servidor deles ("cannot find model cc_search_20260721"), em parte das buscas. Pede a mesma
            # pesquisa sem essa reordenação (cada tentativa ~0,3s); o /health mostra qual forma funcionou.
            for extra, label in (("&rq=", "_sem_ordenacao"), ("&rq=&ltr=false&rerank=false", "_sem_ltr"),
                                 ("&defType=edismax&rq=", "_edismax")):
                docs = search(title, artist, self.client, proxy=False, extra=extra, label=label)
                if docs is not None:
                    return docs
                if "cannot find model" not in getattr(web_search.search_state, "solr_message", ""):
                    break
        if getattr(web_search.search_state, "solr_rejected", False):
            # O Cifra Club quebrou com esse texto (erro interno deles): outras formas do mesmo nome,
            # cada uma leva ~0,3s. O ScraperAPI não adianta: chega no mesmo erro.
            folded = web_search.slugify(title).replace("-", " ")
            for variant, kwargs in ((title, {"phrase": True, "label": "_frase"}),
                                    (folded, {"label": "_sem_acento"}),
                                    (shorter, {"label": "_pedaco"})):
                if not variant or time.monotonic() - started > 6:
                    continue
                docs = search(variant, artist, self.client, proxy=False, **kwargs)
                if docs is not None:
                    return docs
            return None
        if shorter and time.monotonic() - started < 1.0:
            docs = search(shorter, artist, self.client, proxy=False)
            if docs is not None:
                return docs
        left = web_search.CIFRACLUB_SEARCH_BUDGET_SECONDS - (time.monotonic() - started)
        return search(title, artist, self.client, direct=False,
                      proxy_timeout=max(5.0, min(web_search.CIFRACLUB_SEARCH_PROXY_TIMEOUT_SECONDS, left)))

    def search(self, title, artist=None):
        docs = self._documents(title, artist)
        if docs is None:
            raise MusicSourceUnavailable("A pesquisa musical não respondeu")
        query = web_search.slugify(title)
        matches = []
        seen = set()
        for doc in docs:
            if not isinstance(doc, dict) or str(doc.get("tipo", "2")) != "2":
                continue
            try:
                source_id = self._source_id(doc.get("dns"), doc.get("url"))
            except MusicSourceInvalid:
                continue
            name, performer = str(doc.get("txt") or "").strip(), str(doc.get("art") or "").strip()
            if not name or not performer or source_id in seen:
                continue
            song = web_search.slugify(name)
            artist_slug = web_search.slugify(performer)
            if artist and SequenceMatcher(None, web_search.slugify(artist), artist_slug).ratio() < .5:
                continue
            if not (query in song or web_search._title_matches_without_artist(doc, query)
                    or SequenceMatcher(None, query, song).ratio() >= .6):
                continue
            seen.add(source_id)
            matches.append(MusicSourceCandidate(
                self.provider_id, source_id, self.source_name,
                f"https://www.cifraclub.com.br/{source_id}/", name, performer, "lyrics_chords",
            ))
            if len(matches) >= 8:
                break
        return matches

    def fetch(self, source_id):
        parts = str(source_id or "").split("/")
        if len(parts) != 2 or self._source_id(*parts) != source_id:
            raise MusicSourceInvalid("Identidade da música inválida")
        url = f"https://www.cifraclub.com.br/{source_id}/"
        content, _metadata, resolved = web_search._fetch_cifraclub(
            url, self.client, deadline=time.monotonic() + web_search.WEB_SEARCH_BUDGET_SECONDS,
        )
        if not content:
            raise MusicSourceUnavailable("Não foi possível carregar a cifra selecionada")
        # Stable source identity is retained even if the existing reader uses a simplified sheet.
        return MusicSourceResult(
            self.provider_id, source_id, self.source_name, resolved,
            parts[1].replace("-", " "), parts[0].replace("-", " "), content,
            "lyrics_chords", datetime.now(timezone.utc),
        )
