#!/usr/bin/env node
// Checks pwa/static/mecp.js against the MECP spec's own test vectors
// (docs/mecp/tests.json = freetext/tests.json, docs/mecp/canonical.json, both from
// MECP main as of 2026-11-30, newer than the v1.4.1 release), plus
// encoder round trips. Run from the repo root:  node tools/check-mecp.js
const path = require("path");
const root = path.resolve(__dirname, "..");
require(path.join(root, "pwa/static/mecp-en.js"));
const M = require(path.join(root, "pwa/static/mecp.js"));
const tests = require(path.join(root, "docs/mecp/tests.json"));
const canon = require(path.join(root, "docs/mecp/canonical.json"));

let fails = 0, n = 0;
const CONVS = ["appDesignator", "gps", "timestamp", "language", "callsign", "reference", "pax", "duration"];
const fail = (title, msg) => { fails++; console.log(`FAIL ${title}\n     ${msg}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

for (const t of tests) {
  n++;
  const d = M.decode(t.input);
  if (t.expect === null) { if (d) fail(t.title, `expected invalid, got ${JSON.stringify(d.values)}`); continue; }
  if (!d) { fail(t.title, "decoded as not-MECP"); continue; }
  // Each case is a whole decode: a convention it doesn't list (or lists as null)
  // must NOT decode, so all eight are compared every time.
  for (const k of CONVS) {
    const want = t.expect[k] ?? null;
    const key = k === "appDesignator" ? "designator" : k;
    let got = d.values[key] ?? null;
    if (key === "gps" && got) got = { lat: got.lat, lon: got.lon };
    if (!same(got, want)) fail(t.title, `${t.input}\n     ${k}: want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
}
for (const t of canon) {
  n++;
  const got = M.canonical(t.input);
  if (got !== t.canonical) fail(t.title, `${t.input}\n     want ${JSON.stringify(t.canonical)}\n     got  ${JSON.stringify(got)}`);
  // canonical form is a fixed point
  else if (got !== null && M.canonical(got) !== got) fail(t.title + " (idempotent)", got);
}

// Encoder: what we emit is canonical, decodes back, and respects the byte limit.
const enc = [
  [{ severity: 0, codes: ["M07", "M01", "P01"], pax: 2, gps: { lat: 47.3769, lon: 12.1048 }, time: "08:45", callsign: "oe7abc", language: "de" },
    "MECP/0/M01 M07 P01 47.3769,12.1048 @0845 @de ~OE7ABC 2pax"],
  [{ severity: 2, codes: ["C01", "R03"], duration: 90, text: "on  my\nway" }, "MECP/2/C01 R03 1h30min on my way"],
  [{ severity: 3, codes: ["L20"], gps: { lat: -0.0000001, lon: 1.23456789 } }, "MECP/3/L20 0.0,1.234568"],
  [{ severity: 1, codes: ["T05"], reference: "Base_Camp" }, "MECP/1/T05 #base-camp"],
];
for (const [f, want] of enc) {
  n++;
  const r = M.encode(f);
  if (!r.ok || r.text !== want) fail("encode " + want, JSON.stringify(r));
  else if (!M.decode(r.text)) fail("encode decodes " + want, r.text);
}
for (const [f, why] of [
  [{ severity: 0, codes: [] }, "no codes"],
  [{ severity: 0, codes: ["M01"], duration: 5 }, "ETA without R03"],
  [{ severity: 0, codes: ["M01"], callsign: "W1AW-9" }, "SSID callsign"],
  [{ severity: 0, codes: ["M01"], gps: { lat: 91, lon: 0 } }, "bad lat"],
  [{ severity: 0, codes: ["M01"], text: "x".repeat(200) }, "over 200 bytes"],
]) { n++; if (M.encode(f).ok) fail("encode refuses " + why, ""); }
n++; if (!M.encode({ severity: 3, codes: ["L01"], text: "x".repeat(140) }, 140).error) fail("encode limit arg", "");
n++; if (M.summary("MECP/0/M01 P05 2pax") !== "🆘 MAYDAY: Injury, At GPS coordinates · 2 people") fail("summary", M.summary("MECP/0/M01 P05 2pax"));

console.log(`${n - fails}/${n} ok`);
process.exit(fails ? 1 : 0);
