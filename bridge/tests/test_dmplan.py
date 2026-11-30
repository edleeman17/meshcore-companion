from app import dmplan


def test_typical_hops_median_ignores_junk():
    assert dmplan.typical_hops([3, 4, 5, 6, 7, None, 255]) == 5
    assert dmplan.typical_hops([]) == dmplan.DEFAULT_HOPS


def test_flood_wait_scales_with_distance():
    near, far = dmplan.flood_wait(8000, 1), dmplan.flood_wait(8000, 6)
    assert near == 27.0                      # 15 + 12 hops floor, not 1.2 x 8 s
    assert 80 <= far <= 90                   # Bournemouth-ish: ~87 s, not ~10 s
    assert dmplan.flood_wait(8000, 20) == 120.0
    assert dmplan.flood_wait(200000, 1) == 240.0   # never shorter than firmware's own


def test_direct_wait():
    assert dmplan.direct_wait(25000, 6) == 38.0
    assert dmplan.direct_wait(1000, 0) == 10.0


def test_plan():
    assert dmplan.plan(True) == ["direct", "direct", "flood", "flood"]
    assert dmplan.plan(False) == ["flood", "flood"]
