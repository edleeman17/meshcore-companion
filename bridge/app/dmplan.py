"""How long to wait for a DM receipt, and how many tries to make.

The firmware suggests ~500 ms + 16x airtime for a flood (about 10 s on the
narrow preset), which is fine for a neighbour but far too short for someone
five or six hops away: their receipt alone can take a minute to come back.
Giving up early makes things worse — we flood again (more traffic), and after
two direct misses the saved route is thrown away. So waits scale with how far
away the contact usually is, and floods are kept to two tries.
"""
from statistics import median

DEFAULT_HOPS = 3
LATE_WINDOW_S = 600      # keep listening for a receipt after the last try


def typical_hops(path_lens: list) -> int:
    """Median hop count of their recent messages to us (None/255 ignored)."""
    vals = [p for p in path_lens if isinstance(p, int) and 0 <= p < 64]
    return int(round(median(vals))) if vals else DEFAULT_HOPS


def flood_wait(suggested_ms: int, hops: int) -> float:
    """Seconds to wait for a flood receipt: ~12 s per hop each way plus slack."""
    est = min(120.0, max(25.0, 15 + 12 * hops))
    return max(suggested_ms / 1000 * 1.2, est)


def direct_wait(suggested_ms: int, route_hops: int) -> float:
    """Seconds to wait on a saved route (direct packets aren't delayed per hop
    like floods, so this stays shorter)."""
    est = min(60.0, max(10.0, 8 + 5 * route_hops))
    return max(suggested_ms / 1000 * 1.2, est)


def plan(has_route: bool) -> list[str]:
    """Attempt kinds in order. A saved route gets two direct tries before it's
    dropped for a flood; floods stop at two (each one is rebroadcast mesh-wide)."""
    return (["direct", "direct", "flood", "flood"] if has_route else ["flood", "flood"])
