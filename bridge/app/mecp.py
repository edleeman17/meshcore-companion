"""MECP (Mesh Emergency Communication Protocol, https://mecp.radio) for push
notifications: severity and codes in words. The full decoder (conventions,
canonical form, encoder) is the PWA's pwa/static/mecp.js; this only needs the
header. Codebook: mecp_en.json, from mecp-org/MECP languages/en.json (CC BY 4.0)."""
import json
import re
from pathlib import Path

_BOOK = json.loads((Path(__file__).parent / "mecp_en.json").read_text())
# SPEC v1.4.1 §6.1 message pattern (severity, codes, optional freetext).
_MSG = re.compile(r"MECP/([0-3])/([A-Z][0-9]{2}(?: [A-Z][0-9]{2})*)(?: ([^ \t\n\f\r\x85  ](?:[^\n\f\r\x85  ]*[^ \t\n\f\r\x85  ])?))?")
_FORBIDDEN = re.compile(r"[\r\n\f\x85  ]")
_ICON = ["🆘", "⚠️", "🔶", "ℹ️"]


def parse(text: str) -> dict | None:
    """Severity, codes and freetext of an MECP message, or None."""
    if not isinstance(text, str):
        return None
    for end in ("\r\n", "\n", "\r"):
        if text.endswith(end):
            text = text[: -len(end)]
            break
    if _FORBIDDEN.search(text):
        return None
    m = _MSG.fullmatch(text)
    if not m:
        return None
    return {"severity": int(m[1]), "codes": m[2].split(" "), "freetext": m[3]}


def code_text(code: str) -> str:
    if code in _BOOK["codes"]:
        return _BOOK["codes"][code]
    return "Private use" if code[0] == "U" else f"Unknown code {code}"


def alarming(text: str) -> bool:
    """MAYDAY or URGENT, and not a drill: worth a push even from a quiet channel."""
    p = parse(text)
    return bool(p and p["severity"] <= 1 and "D01" not in p["codes"])


def push_text(text: str) -> str | None:
    """What a push notification says instead of the raw MECP string."""
    p = parse(text)
    if not p:
        return None
    sev = _BOOK["severities"][str(p["severity"])]["local"]
    drill = "DRILL · " if "D01" in p["codes"] else ""
    body = f"{_ICON[p['severity']]} {drill}{sev}: {', '.join(code_text(c) for c in p['codes'])}"
    if p["freetext"]:
        body += f" · {p['freetext']}"
    return body[:200]
