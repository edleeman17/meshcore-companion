from app import mecp


def test_parse_and_push_text():
    assert mecp.parse("MECP/0/M01 P05 2pax 50.1,-1.2\n") == {
        "severity": 0, "codes": ["M01", "P05"], "freetext": "2pax 50.1,-1.2"}
    assert mecp.push_text("MECP/0/M01 P05") == "🆘 MAYDAY: Injury, At GPS coordinates"
    assert mecp.push_text("MECP/3/D01 M01") == "ℹ️ DRILL · ROUTINE: This is a drill, Injury"
    assert mecp.push_text("MECP/1/U04 rem x").startswith("⚠️ URGENT: Private use")


def test_not_mecp():
    for t in ["MECP/1/T05 ", "MECP/4/T05", "mecp/1/T05", "MECP/1/t05", "hello", "MECP/1/T05\nx", None]:
        assert mecp.parse(t) is None


def test_alarming():
    assert mecp.alarming("MECP/0/M01")
    assert mecp.alarming("MECP/1/T05")
    assert not mecp.alarming("MECP/2/T05")
    assert not mecp.alarming("MECP/0/D01 M01")   # a drill never wakes anyone


def test_codebook_matches_pwa():
    import json
    from pathlib import Path
    js = (Path(__file__).parents[2] / "pwa/static/mecp-en.js").read_text()
    book = json.loads(js.split("globalThis.MECP_EN = ", 1)[1].rstrip().rstrip(";"))
    assert book == mecp._BOOK
