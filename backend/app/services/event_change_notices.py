"""Reconhece transposição sem confundir com edição de letra ou progressão."""
from __future__ import annotations

import re

from .harmonic_normalizer import CHORD_RE, is_client_chord
from .vocal_key_history import musical_key


_SEPARATOR = re.compile(r"(?:[|:]+|\(?\d+[xX×]\)?)")
_TOKEN = re.compile(r"[|:]+|[^\s|:]+")


def _chord_line(line: str) -> list[tuple] | None:
    result = []
    chords = 0
    for raw in _TOKEN.findall(line):
        if _SEPARATOR.fullmatch(raw):
            result.append(("marker", raw))
            continue
        token = raw.replace("♭", "b").replace("♯", "#")
        if not is_client_chord(token):
            return None
        match = CHORD_RE.fullmatch(token)
        if not match:
            return None
        root, quality, bass = match.group("root", "quality", "bass")
        result.append(("chord", musical_key(root)[1][0], quality,
                       musical_key(bass)[1][0] if bass else None))
        chords += 1
    return result if chords else None


def is_sheet_transposition(before: str, after: str, old_key: str, new_key: str) -> bool:
    """Confirma o mesmo conteúdo transposto; na dúvida, mantém o detalhe no aviso."""
    origin, target = musical_key(old_key), musical_key(new_key)
    if not origin or not target or origin[1][1] != target[1][1]:
        return False
    shift = (target[1][0] - origin[1][0]) % 12
    if not shift:
        return False
    original, changed = before.splitlines(), after.splitlines()
    if len(original) != len(changed):
        return False
    has_chords = False
    for old_line, new_line in zip(original, changed):
        old_tokens, new_tokens = _chord_line(old_line), _chord_line(new_line)
        if old_tokens is None or new_tokens is None:
            if old_line != new_line:
                return False
            continue
        if len(old_tokens) != len(new_tokens):
            return False
        for old_token, new_token in zip(old_tokens, new_tokens):
            if old_token[0] == "marker":
                if old_token != new_token:
                    return False
                continue
            _, root, quality, bass = old_token
            if new_token != ("chord", (root + shift) % 12, quality,
                             (bass + shift) % 12 if bass is not None else None):
                return False
            has_chords = True
    return has_chords
