import socket

import pytest

from app import preview


def dns(monkeypatch, table):
    def look(host, port, *a):
        if host not in table:
            raise socket.gaierror("no such host")
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in table[host]]
    monkeypatch.setattr(preview.socket, "getaddrinfo", look)


@pytest.fixture(autouse=True)
def fresh():
    preview._cache.clear()


@pytest.mark.parametrize("url", ["http://a.com/", "https://a.com:8443/", "https://u:p@a.com/", "file:///etc/passwd",
                                 "https:///x", "https://a.com/\r\nX: y", "https://a.com:bad/", "https://[::1"])
def test_refuses_odd_links(url):
    with pytest.raises(preview.Refused):
        preview.split(url)


@pytest.mark.parametrize("ip", ["127.0.0.1", "192.168.1.1", "10.0.0.1", "172.16.0.1", "169.254.169.254",
                                "100.64.0.1", "0.0.0.0", "224.0.0.1"])
def test_refuses_private_addresses(monkeypatch, ip):
    dns(monkeypatch, {"evil.com": ["8.8.8.8", ip]})   # one bad address is enough
    with pytest.raises(preview.Refused):
        preview.public_ip("evil.com")


def test_redirect_into_the_lan_is_refused(monkeypatch):
    dns(monkeypatch, {"a.com": ["8.8.8.8"], "router.lan": ["192.168.1.1"]})
    real, asked = preview._get, []

    def get(url, deadline):
        asked.append(url)
        return ("https://router.lan/", "", "") if "a.com" in url else real(url, deadline)
    monkeypatch.setattr(preview, "_get", get)
    assert preview.fetch("https://a.com/") == {"error": "not a public address"}
    assert asked == ["https://a.com/", "https://router.lan/"]


PAGE = """<html><head><title>Plain</title><meta property="og:title" content="A &amp; B">
<meta property="og:site_name" content="ImgBB"><meta property="og:image" content="%s"></head>"""


def test_reads_the_card(monkeypatch):
    dns(monkeypatch, {"a.com": ["8.8.8.8"]})
    monkeypatch.setattr(preview, "_get", lambda u, d: (None, "text/html", PAGE % "/p.jpg"))
    d = preview.fetch("https://a.com/x")
    assert (d["title"], d["site"], d["image"]) == ("A & B", "ImgBB", "https://a.com/p.jpg")


@pytest.mark.parametrize("img", ["https://router.lan/reboot", "http://a.com/p.jpg", "javascript:alert(1)"])
def test_drops_unsafe_pictures(monkeypatch, img):
    dns(monkeypatch, {"a.com": ["8.8.8.8"], "router.lan": ["192.168.1.1"]})
    monkeypatch.setattr(preview, "_get", lambda u, d: (None, "text/html", PAGE % img))
    assert preview.fetch("https://a.com/x")["image"] is None


def test_direct_picture_and_failure(monkeypatch):
    monkeypatch.setattr(preview, "_get", lambda u, d: (None, "image/jpeg", ""))
    assert preview.fetch("https://a.com/p.jpg")["image"] == "https://a.com/p.jpg"

    def boom(u, d):
        raise OSError("down")
    monkeypatch.setattr(preview, "_get", boom)
    assert "error" in preview.fetch("https://b.com/")
