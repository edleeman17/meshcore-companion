"""Link previews: the title and picture address a web page offers for sharing (Open Graph).

The link comes from a stranger's message, so the fetch is fenced in: https on port
443 only, public IPv4 addresses only (checked, then connected to by address, so a DNS
answer can't change in between), every redirect re-checked, small and short.
The bridge never downloads pictures; the browser loads the one picture itself.
Turn it off with LINK_PREVIEWS=0.
"""
import http.client
import ipaddress
import os
import re
import socket
import ssl
import time
from collections import OrderedDict
from html.parser import HTMLParser
from urllib.parse import quote, urljoin, urlsplit

ENABLED = os.environ.get("LINK_PREVIEWS", "1").strip().lower() not in ("0", "false", "no", "off")
MAX_BYTES = 768 * 1024
MAX_REDIRECTS = 4
DEADLINE = 12          # seconds for the whole thing, redirects included
KEEP, KEEP_FAILED, KEEP_MAX = 24 * 3600, 300, 200
IMAGE_TYPES = ("image/jpeg", "image/png", "image/gif", "image/webp", "image/avif")
_ctx = ssl.create_default_context()
_cache: OrderedDict = OrderedDict()   # url -> (expires, result)


class Refused(ValueError):
    """Not a link we fetch."""


def split(url: str):
    """(host, path) of an acceptable link, else Refused."""
    if len(url) > 2000 or re.search(r"[\x00-\x20\x7f]", url):
        raise Refused("bad link")
    try:
        u = urlsplit(url)
        port = u.port
        host = (u.hostname or "").encode("idna").decode()
    except ValueError as e:   # includes UnicodeError
        raise Refused("bad link") from e
    if u.scheme != "https" or port not in (None, 443) or not host or "@" in u.netloc:
        raise Refused("only plain https links")
    path = quote(u.path or "/", safe="/%:@!$&'()*+,;=~-._")
    return host, path + (("?" + quote(u.query, safe="/%:@!$&'()*+,;=~-._?")) if u.query else "")


def public_ip(host: str) -> str:
    """An address for host, refused unless every one it has is on the public internet."""
    ips = {a[4][0] for a in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)}
    for ip in ips:
        a = ipaddress.ip_address(ip)
        if not a.is_global or a.is_multicast:
            raise Refused("not a public address")
    if not ips:
        raise Refused("no address")
    return sorted(ips)[0]


class _Conn(http.client.HTTPSConnection):
    """Connects to an already checked address; TLS still verifies the host name."""
    def __init__(self, host, ip, timeout):
        super().__init__(host, 443, timeout=timeout, context=_ctx)
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, 443), self.timeout)
        try:
            self.sock = _ctx.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


class _Meta(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta, self.title, self._in = {}, "", False

    def handle_starttag(self, tag, attrs):
        if tag == "title" and not self.title:
            self._in = True
        elif tag == "meta":
            a = dict(attrs)
            k = (a.get("property") or a.get("name") or "").lower()
            if k and a.get("content"):
                self.meta.setdefault(k, a["content"])

    def handle_endtag(self, tag):
        if tag == "title":
            self._in = False

    def handle_data(self, data):
        if self._in:
            self.title += data


def _clean(s, n):
    s = " ".join((s or "").split())
    return s if len(s) <= n else s[:n - 1].rstrip() + "…"


def parse(html: str, base: str) -> dict:
    p = _Meta()
    p.feed(html)
    m = p.meta
    img = m.get("og:image:secure_url") or m.get("og:image") or m.get("twitter:image") or m.get("twitter:image:src")
    return {"title": _clean(m.get("og:title") or m.get("twitter:title") or p.title, 140),
            "description": _clean(m.get("og:description") or m.get("description"), 200),
            "site": _clean(m.get("og:site_name"), 60),
            "image": urljoin(base, img.strip()) if img else None}


def _get(url: str, deadline: float):
    """One request. Returns (redirect target, content type, text)."""
    host, path = split(url)
    left = deadline - time.monotonic()
    if left <= 0:
        raise TimeoutError("too slow")
    c = _Conn(host, public_ip(host), min(left, 6))
    try:
        c.request("GET", path, headers={"User-Agent": "Mozilla/5.0 (compatible; meshcore-companion link preview)",
                                        "Accept": "text/html,image/*;q=0.8", "Accept-Encoding": "identity"})
        r = c.getresponse()
        if r.status in (301, 302, 303, 307, 308) and r.getheader("location"):
            return urljoin(url, r.getheader("location")), "", ""
        if r.status != 200:
            raise OSError(f"HTTP {r.status}")
        ctype = (r.getheader("content-type") or "").split(";")[0].strip().lower()
        if ctype not in ("text/html", "application/xhtml+xml"):
            return None, ctype, ""
        buf = b""
        while len(buf) < MAX_BYTES and b"</head>" not in buf[-20000:].lower():
            if time.monotonic() > deadline:
                raise TimeoutError("too slow")
            chunk = r.read1(16384)
            if not chunk:
                break
            buf += chunk
        charset = r.headers.get_content_charset() or "utf-8"
        try:
            return None, ctype, buf.decode(charset, "replace")
        except LookupError:
            return None, ctype, buf.decode("utf-8", "replace")
    finally:
        c.close()


def _load(url: str) -> dict:
    deadline, at = time.monotonic() + DEADLINE, url
    for _ in range(MAX_REDIRECTS + 1):
        nxt, ctype, text = _get(at, deadline)
        if nxt:
            at = nxt
            continue
        site = split(at)[0].removeprefix("www.")
        if ctype in IMAGE_TYPES:
            return {"title": "", "description": "", "site": site, "image": at}
        d = parse(text, at) if text else {"title": "", "description": "", "site": "", "image": None}
        d["site"] = d["site"] or site
        if d["image"]:
            try:   # the browser loads it, so it must not point into the reader's network
                public_ip(split(d["image"])[0])
            except (Refused, OSError):
                d["image"] = None
        return d
    raise OSError("too many redirects")


def fetch(url: str) -> dict:
    """Blocking; run it in a thread. Never raises: a failure is {"error": ...}."""
    now = time.time()
    hit = _cache.get(url)
    if hit and hit[0] > now:
        return hit[1]
    try:
        d = _load(url)
        if not d["title"] and not d["image"]:
            d = {"error": "no preview"}
    except Refused as e:
        d = {"error": str(e)}
    except (OSError, http.client.HTTPException, ValueError):
        d = {"error": "couldn't load the page"}
    _cache[url] = (now + (KEEP_FAILED if "error" in d else KEEP), d)
    _cache.move_to_end(url)
    while len(_cache) > KEEP_MAX:
        _cache.popitem(last=False)
    return d
