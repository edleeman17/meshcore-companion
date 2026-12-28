// MECP (Mesh Emergency Communication Protocol) decoder and encoder, to the spec
// on MECP main as of 2026-11-30 (v1.4.1 plus the unreleased claim-order and
// colon-clock rules, mecp-org/MECP#53).
// Spec: https://github.com/mecp-org/MECP/blob/main/SPEC.md (CC0). Section refs
// below are to that spec. Checked against its freetext/tests.json and
// canonical.json vectors by tools/check-mecp.js.
//
// A message looks like  MECP/<severity>/<codes> [freetext]  e.g.
//   MECP/0/M01 M07 P01 2pax 47.3769,12.1048 @0845 ~OE7ABC @de
// Codes map to text through the codebook (mecp-en.js), so a receiver reads
// them in its own language with no internet.
(function (root) {
  "use strict";

  // §6.1 message pattern. JS needs the u flag for the \u escapes to be code points.
  const MSG_RE = /^MECP\/([0-3])\/([A-Z][0-9]{2}(?: [A-Z][0-9]{2})*)(?: ([^ \t\n\f\r\u0085\u2028\u2029](?:[^\n\f\r\u0085\u2028\u2029]*[^ \t\n\f\r\u0085\u2028\u2029])?))?$/u;
  const FORBIDDEN = /[\r\n\f\u0085\u2028\u2029]/u;

  // §6.1 rule 4: the one-code-point boundary around a decoded token.
  const B = "[\\t\\n\\f\\r ,.;:!?'\"()\\[\\]{}\\u00A0\\u1680\\u2000-\\u200A\\u202F\\u205F\\u3000" +
    "\\u060C\\u061B\\u061F\\u06D4\\u00AB\\u00BB\\u2013\\u2014\\u2018-\\u201D\\u2026" +
    "\\u3001\\u3002\\u300C-\\u300F\\u3010\\u3011\\uFF01\\uFF08\\uFF09\\uFF0C\\uFF0E\\uFF1A\\uFF1B\\uFF1F]";
  // Lookarounds keep the boundary out of the match, so the match IS the token (rule 7).
  const conv = (p) => new RegExp(`(?<=^|${B})(?:${p})(?=${B}|$)`, "gdu");
  const first = (p) => new RegExp(`^(?:${p})(?=${B}|$)`, "gdu");
  const WS_RUN = /[\t    -   　﻿]+/gu;

  const RX = {
    designator: first("([a-z][a-z0-9-]{0,31})"),
    gps: conv("([+-]?[0-9]+\\.[0-9]+), ?([+-]?[0-9]+\\.[0-9]+)"),
    timestamp: conv("@([01]?[0-9]|2[0-3]):?([0-5][0-9])"),
    language: conv("@([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*)"),
    callsign: conv("~([A-Za-z0-9/]+)"),
    reference: conv("#([A-Za-z0-9_-]+)"),
    pax: conv("0*([1-9][0-9]*) ?[Pp][Aa][Xx]"),
    dur: [
      conv("(?:[Ee][Tt][Aa] ?)?([0-9]+) ?[Hh] ?([0-9]+) ?[Mm][Ii][Nn]"),
      conv("(?:[Ee][Tt][Aa] ?)?([0-9]+) ?[Hh]"),
      conv("(?:[Ee][Tt][Aa] ?)?([0-9]+) ?[Mm][Ii][Nn]"),
      conv("(?:[Ee][Tt][Aa] ?)?([0-9]+) ?[Dd]"),
    ],
    durBare: first("(?:[Ee][Tt][Aa] ?)?([0-9]+)([.,][0-9]+)?"),
  };
  const ORDER = ["designator", "gps", "timestamp", "language", "callsign", "reference", "pax", "duration"];

  const isDigit = (c) => c >= "0" && c <= "9";
  // The digit run at g1 is the fraction of a decimal: "1.5 pax", "2,5 pax".
  const isFraction = (t, i) => (t[i - 1] === "." || t[i - 1] === ",") && isDigit(t[i - 2] || "");
  // The digit run at g1 is the minutes of an hour-colon clock: "14:30 pax", "@6:30h".
  function isClockMinute(t, i, g) {
    if (t[i - 1] !== ":" || !/^[0-5][0-9]$/.test(g)) return false;
    let k = i - 2;
    while (k >= 0 && isDigit(t[k])) k--;
    return /^(?:[01]?[0-9]|2[0-3])$/.test(t.slice(k + 1, i - 1));
  }

  // First match by position that passes validation and touches no claimed character
  // (rules 5-6). A failed match is skipped and the search resumes after it.
  function find(re, t, claimed, ok) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(t))) {
      const s = m.index, e = s + m[0].length;
      if (!claimed.some(([a, b]) => s < b && a < e) && ok(m)) return m;
      re.lastIndex = e > s ? e : s + 1;
    }
    return null;
  }
  const g1at = (m) => m.indices[1][0];

  const CHECK = {
    designator: (m) => m.index === 0,
    gps: (m) => Math.abs(+m[1]) <= 90 && Math.abs(+m[2]) <= 180,
    timestamp: () => true,
    language: () => true,
    callsign: (m) => m[1].length <= 12,
    reference: () => true,
    pax: (m, t) => !isFraction(t, g1at(m)) && !isClockMinute(t, g1at(m), m[1]),
  };
  const VALUE = {
    designator: (m) => m[1],
    gps: (m) => ({ lat: +m[1], lon: +m[2], raw: [m[1], m[2]] }),
    timestamp: (m) => m[1].padStart(2, "0") + ":" + m[2],
    language: (m) => asciiLower(m[1]).replace(/_/g, "-"),
    callsign: (m) => asciiUpper(m[1]),
    reference: (m) => asciiLower(m[1]).replace(/_/g, "-"),
    pax: (m) => parseInt(m[1], 10),
  };
  // §6.1 rule 5: ASCII-only, locale-independent case folding.
  const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  const asciiUpper = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 32));

  function findDuration(t, claimed) {
    const durOk = (m, t) => !isFraction(t, g1at(m)) && !isClockMinute(t, g1at(m), m[1]);
    const mins = [(m) => +m[1] * 60 + +m[2], (m) => +m[1] * 60, (m) => +m[1], (m) => +m[1] * 1440];
    let best = null;
    RX.dur.forEach((re, i) => {
      const m = find(re, t, claimed, (m) => durOk(m, t) && mins[i](m) > 0);
      if (m && (!best || m.index < best.m.index)) best = { m, v: mins[i](m) };
    });
    if (best) return best;
    // Pattern 5: a bare number, first freetext token only, read as minutes.
    const m = find(RX.durBare, t, claimed, (m) => {
      if (m[2] !== undefined || +m[1] <= 0 || isClockMinute(t, g1at(m), m[1])) return false;
      const e = m.indices[1][1];
      if ((t[e] === "." || t[e] === ",") && isDigit(t[e + 1] || "")) return false;
      return !(t[e] === ":" && /^[0-5][0-9]$/.test(t.slice(e + 1, e + 3)));
    });
    return m ? { m, v: +m[1] } : null;
  }

  // Decode a received text. Returns null when it isn't an MECP message.
  // .values: extracted conventions; .claims: token spans in .freetext (rule 7).
  function decode(input) {
    if (typeof input !== "string") return null;
    let s = input.replace(/(?:\r\n|\n|\r)$/, "");
    if (FORBIDDEN.test(s)) return null;
    const mm = MSG_RE.exec(s);
    if (!mm) return null;
    const codes = mm[2].split(" ");
    const t = mm[3] || "";
    const claimed = [], claims = [], values = {};
    const hasU = codes.some((c) => c[0] === "U"), hasR03 = codes.includes("R03");
    for (const k of ORDER) {
      if (!t) break;
      let hit = null;
      if (k === "duration") { if (hasR03) hit = findDuration(t, claimed); }
      else if (k !== "designator" || hasU) {
        const m = find(RX[k], t, claimed, (m) => CHECK[k](m, t));
        if (m) hit = { m, v: VALUE[k](m) };
      }
      if (!hit) continue;
      const span = [hit.m.index, hit.m.index + hit.m[0].length];
      claimed.push(span);
      claims.push({ kind: k, start: span[0], end: span[1], value: hit.v });
      values[k] = hit.v;
    }
    claims.sort((a, b) => a.start - b.start);
    return { severity: +mm[1], codes, freetext: t || null, values, claims };
  }

  // §6.6 GPS: round to 6 fractional digits half away from zero, using the
  // decimal string itself so no float error creeps in.
  function canonCoord(raw) {
    let sign = "";
    if (raw[0] === "+" || raw[0] === "-") { sign = raw[0] === "-" ? "-" : ""; raw = raw.slice(1); }
    let [ip, fp] = raw.split(".");
    let n = BigInt(ip + fp.slice(0, 6).padEnd(6, "0"));
    if (fp.length > 6 && fp[6] >= "5") n += 1n;
    let digits = n.toString().padStart(7, "0");
    ip = digits.slice(0, -6).replace(/^0+(?=.)/, "");
    fp = digits.slice(-6).replace(/0+$/, "") || "0";
    if (n === 0n) sign = "";
    return `${sign}${ip}.${fp}`;
  }
  function canonDuration(min) {
    if (min % 1440 === 0) return `${min / 1440}d`;
    if (min % 60 === 0) return `${min / 60}h`;
    if (min > 60) return `${Math.floor(min / 60)}h${min % 60}min`;
    return `${min}min`;
  }
  const CANON = {
    designator: (v) => v,
    gps: (v) => `${canonCoord(v.raw[0])},${canonCoord(v.raw[1])}`,
    timestamp: (v) => "@" + v.replace(":", ""),
    language: (v) => "@" + v,
    callsign: (v) => "~" + v,
    reference: (v) => "#" + v,
    pax: (v) => `${v}pax`,
    duration: canonDuration,
  };

  // §6.6 canonical form of a message (or of a decoded one).
  function canonical(input) {
    const d = typeof input === "string" ? decode(input) : input;
    if (!d) return null;
    const out = ["MECP/" + d.severity + "/" + [...d.codes].sort().join(" ")];
    for (const k of ORDER) if (k in d.values) out.push(CANON[k](d.values[k]));
    if (d.freetext) {
      let rest = "", at = 0;
      for (const c of d.claims) { rest += d.freetext.slice(at, c.start); at = c.end; }
      rest = (rest + d.freetext.slice(at)).replace(WS_RUN, " ").replace(/^ +| +$/g, "");
      if (rest) out.push(rest);
    }
    return out.join(" ");
  }

  const bytes = (s) => new TextEncoder().encode(s).length;
  const ENC = {
    designator: /^[a-z][a-z0-9-]{0,31}$/,
    language: /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/,
    callsign: /^[A-Z0-9]+(?:\/[A-Z0-9]+)*$/,
    reference: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
  };

  // Build a transmittable message from structured fields. Refuses (ok: false)
  // rather than emit anything non-conforming or over `limit` bytes (§6.1 Encoders).
  // f: { severity, codes[], gps:{lat,lon}, time:"HH:MM", language, callsign,
  //      reference, pax, duration (minutes, needs R03), designator, text }
  function encode(f, limit = 200) {
    const err = (e) => ({ ok: false, error: e });
    if (![0, 1, 2, 3].includes(+f.severity)) return err("Pick a severity.");
    const codes = (f.codes || []).filter(Boolean);
    if (!codes.length) return err("Pick at least one code.");
    if (codes.some((c) => !/^[A-Z][0-9]{2}$/.test(c))) return err("A code must be a capital letter and two digits.");
    const parts = [];
    if (f.designator != null && f.designator !== "") {
      if (!ENC.designator.test(f.designator)) return err("App designator: lowercase letters, digits and -.");
      parts.push(f.designator);
    }
    if (f.gps) {
      const { lat, lon } = f.gps;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return err("Position is out of range.");
      parts.push(`${canonCoord(lat.toFixed(7))},${canonCoord(lon.toFixed(7))}`);
    }
    if (f.time) {
      if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.time)) return err("Time must be HH:MM.");
      parts.push("@" + f.time.replace(":", ""));
    }
    for (const [k, sig, norm] of [["language", "@", asciiLower], ["callsign", "~", asciiUpper], ["reference", "#", asciiLower]]) {
      if (f[k] == null || f[k] === "") continue;
      const v = norm(String(f[k]).trim()).replace(/_/g, "-");
      if (!ENC[k].test(v) || (k === "callsign" && v.length > 12)) return err(`${k[0].toUpperCase() + k.slice(1)} "${f[k]}" isn't valid.`);
      parts.push(sig + v);
    }
    if (f.pax != null && f.pax !== "") {
      const n = +f.pax;
      if (!Number.isInteger(n) || n < 1) return err("People must be a whole number, 1 or more.");
      parts.push(`${n}pax`);
    }
    if (f.duration != null && f.duration !== "") {
      const n = +f.duration;
      if (!codes.includes("R03")) return err("An ETA needs the R03 code.");
      if (!Number.isInteger(n) || n < 1) return err("ETA must be a whole number of minutes, 1 or more.");
      parts.push(canonDuration(n));
    }
    // Freetext: one line, no odd whitespace or BOM (§6.1 rule 8).
    const text = String(f.text || "").replace(/[\r\n\f\u0085\u2028\u2029]/gu, " ").replace(WS_RUN, " ").trim();
    if (text) parts.push(text);
    const raw = `MECP/${+f.severity}/${codes.join(" ")}${parts.length ? " " + parts.join(" ") : ""}`;
    const out = canonical(raw);
    if (!out) return err("That doesn't make a valid MECP message.");
    const n = bytes(out);
    if (n > limit) return { ok: false, error: `Too long: ${n} of ${limit} bytes.`, text: out, bytes: n };
    return { ok: true, text: out, bytes: n };
  }

  const book = () => root.MECP_EN || { severities: {}, categories: {}, codes: {} };
  const SEV_ICON = ["🆘", "⚠️", "🔶", "ℹ️"];
  // Human words for a code, including the ones no codebook has.
  function codeText(c) {
    const t = book().codes[c];
    if (t) return t;
    if (c[0] === "U") return "Private use (app-specific)";
    return "Unknown code";
  }
  // One line for a push notification or a chat-list preview.
  function summary(d) {
    if (typeof d === "string") d = decode(d);
    if (!d) return null;
    const sev = book().severities[d.severity]?.local || ["MAYDAY", "URGENT", "SAFETY", "ROUTINE"][d.severity];
    const bits = [d.codes.map(codeText).join(", ")];
    if (d.values.pax) bits.push(`${d.values.pax} ${d.values.pax === 1 ? "person" : "people"}`);
    if (d.values.timestamp) bits.push(`at ${d.values.timestamp}`);
    if (d.values.duration) bits.push(`ETA ${canonDuration(d.values.duration)}`);
    if (d.values.callsign) bits.push(`from ${d.values.callsign}`);
    return `${SEV_ICON[d.severity]} ${sev}: ${bits.join(" · ")}`;
  }

  const api = { decode, canonical, encode, summary, codeText, canonDuration, bytes, SEV_ICON, book };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MECP = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
