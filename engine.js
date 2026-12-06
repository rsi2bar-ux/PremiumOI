// GAMMAX ULTIMATE — SETUP ENGINE (runs inside the backend, 24x7 while market is open)
// Decodes the trader's method: RSI(4 sources) x SMA zone-cross -> overbought/oversold line exit, OI/dOI walls,
// EMA15 + Hull(55), higher-TF (5m/15m) alignment, liquidity sweeps (seller SL hunting), trail-SL trade management.
// Everything is mirrored: PE (put buying) = bearish, CE (call buying) = bullish. Executed data only (OI, dOI, volume, price) — no depth spoofing.
import fs from "node:fs";
import path from "node:path";

export const TF_MS = { "15s": 15000, "30s": 30000, "1m": 60000, "3m": 180000, "5m": 300000, "15m": 900000 };
export const DEFAULT_CFG = {
  mode: 3, priceSrc: "close", volSrc: "close", oiSrc: "close", dOiSrc: "close", callSrc: "high", putSrc: "low",
  rsiLen: 9, smaLen: 14, lookback: 3, neutral: 2, ob: 70, mid: 50, os: 30, zoneRule: "either",
  hullLen: 55, emaLen: 15, entryTf: "30s", confirmTf: "1m", htf1: "5m", htf2: "15m",
  armBars: 8, strict: true, minScore: 60, watchAlerts: false, lineAlert: false,
  lockStrikes: 8, slBufferPct: 0.03, slBars: 10, sweepBars: 12, premiumSlPct: 30, cooldownSec: 120, push: true, wallBandMult: 1.5
};
const SRC_OHLC = ["close", "open", "high", "low"];
const PRICE_SRC = ["close", "open", "high", "low", "hl2", "hlc3", "ohlc4", "hlcc4"];
export function sanitizeCfg(inp, base = DEFAULT_CFG) {
  const o = Object.assign({}, base, inp || {});
  const int = (v, lo, hi, d) => { const n = Math.round(parseFloat(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const flt = (v, lo, hi, d) => { const n = parseFloat(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  const pick = (v, l, d) => (l.includes(v) ? v : d);
  const bool = (v, d) => (v === true || v === "true" || v === 1 || v === "1" ? true : v === false || v === "false" || v === 0 || v === "0" ? false : d);
  const tfs = Object.keys(TF_MS);
  return {
    mode: int(o.mode, 1, 4, 3), priceSrc: pick(o.priceSrc, PRICE_SRC, "close"), volSrc: pick(o.volSrc, SRC_OHLC, "close"), oiSrc: pick(o.oiSrc, SRC_OHLC, "close"),
    dOiSrc: pick(o.dOiSrc, SRC_OHLC, "close"), callSrc: pick(o.callSrc, SRC_OHLC, "high"), putSrc: pick(o.putSrc, SRC_OHLC, "low"),
    rsiLen: int(o.rsiLen, 2, 100, 9), smaLen: int(o.smaLen, 1, 100, 14), lookback: int(o.lookback, 1, 50, 3), neutral: flt(o.neutral, 0.5, 30, 2),
    ob: int(o.ob, 51, 99, 70), mid: int(o.mid, 1, 99, 50), os: int(o.os, 1, 49, 30), zoneRule: pick(o.zoneRule, ["either", "both", "rsi"], "either"),
    hullLen: int(o.hullLen, 2, 200, 55), emaLen: int(o.emaLen, 2, 200, 15),
    entryTf: pick(o.entryTf, tfs, "30s"), confirmTf: pick(o.confirmTf, tfs, "1m"), htf1: pick(o.htf1, tfs, "5m"), htf2: pick(o.htf2, tfs, "15m"),
    armBars: int(o.armBars, 1, 40, 8), strict: bool(o.strict, true), minScore: int(o.minScore, 30, 95, 60), watchAlerts: bool(o.watchAlerts, false), lineAlert: bool(o.lineAlert, false),
    lockStrikes: int(o.lockStrikes, 3, 12, 8), slBufferPct: flt(o.slBufferPct, 0, 1, 0.03), slBars: int(o.slBars, 3, 60, 10), sweepBars: int(o.sweepBars, 3, 60, 12),
    premiumSlPct: int(o.premiumSlPct, 5, 90, 30), cooldownSec: int(o.cooldownSec, 0, 1800, 120), push: bool(o.push, true), wallBandMult: flt(o.wallBandMult, 0.5, 6, 1.5)
  };
}

// ---------------- indicator maths (Pine-accurate) ----------------
export function sma(a, n) { const o = new Array(a.length).fill(NaN); for (let i = n - 1; i < a.length; i++) { let s = 0, ok = true; for (let j = i - n + 1; j <= i; j++) { const v = a[j]; if (!Number.isFinite(v)) { ok = false; break; } s += v; } if (ok) o[i] = s / n; } return o; }
export function ema(a, n) { const o = new Array(a.length).fill(NaN), k = 2 / (n + 1); let prev = NaN; for (let i = 0; i < a.length; i++) { if (!Number.isFinite(a[i])) { continue; } if (!Number.isFinite(prev)) { if (i >= n - 1) { let s = 0, ok = true; for (let j = i - n + 1; j <= i; j++) { if (!Number.isFinite(a[j])) { ok = false; break; } s += a[j]; } if (ok) { prev = s / n; o[i] = prev; } } } else { prev = a[i] * k + prev * (1 - k); o[i] = prev; } } return o; }
export function wma(a, n) { const o = new Array(a.length).fill(NaN), w = n * (n + 1) / 2; for (let i = n - 1; i < a.length; i++) { let s = 0, ok = true; for (let j = 0; j < n; j++) { const v = a[i - j]; if (!Number.isFinite(v)) { ok = false; break; } s += v * (n - j); } if (ok) o[i] = s / w; } return o; }
export function hma(a, n) { const h = Math.floor(n / 2), sq = Math.round(Math.sqrt(n)), w1 = wma(a, h), w2 = wma(a, n); return wma(w1.map((v, i) => 2 * v - w2[i]), sq); }
export function rsi(src, n) { const o = new Array(src.length).fill(NaN); const f = src.findIndex(v => Number.isFinite(v)); if (f < 0) return o; let ag = 0, al = 0; for (let i = f + 1; i < src.length; i++) { if (!Number.isFinite(src[i]) || !Number.isFinite(src[i - 1])) return o; const ch = src[i] - src[i - 1], g = Math.max(ch, 0), l = Math.max(-ch, 0), k = i - f; if (k <= n) { ag += g; al += l; if (k === n) { ag /= n; al /= n; } else continue; } else { ag = (ag * (n - 1) + g) / n; al = (al * (n - 1) + l) / n; } o[i] = al === 0 ? 100 : ag === 0 ? 0 : 100 - 100 / (1 + ag / al); } return o; }
const F = { open: 0, high: 1, low: 2, close: 3 };
function priceVal(r, s) { switch (s) { case "open": return r.o; case "high": return r.h; case "low": return r.l; case "hl2": return (r.h + r.l) / 2; case "hlc3": return (r.h + r.l + r.c) / 3; case "ohlc4": return (r.o + r.h + r.l + r.c) / 4; case "hlcc4": return (r.h + r.l + 2 * r.c) / 4; default: return r.c; } }

// samples [{t(ms),oi,ce,pe,vol}] -> closed OHLC bars (forward-filled)
export function buildOiBars(samples, tf, nowMs) {
  const keys = ["oi", "ce", "pe", "vol"], bk = new Map();
  for (const s of samples) {
    const b = Math.floor(s.t / tf) * tf; let bar = bk.get(b);
    if (!bar) { bar = { t: b }; for (const k of keys) bar[k] = [NaN, NaN, NaN, NaN]; bk.set(b, bar); }
    for (const k of keys) { const v = s[k]; if (v == null || !Number.isFinite(v)) continue; const a = bar[k]; if (!Number.isFinite(a[0])) { a[0] = a[1] = a[2] = a[3] = v; } else { a[1] = Math.max(a[1], v); a[2] = Math.min(a[2], v); a[3] = v; } }
  }
  if (!bk.size) return [];
  let first = Infinity; for (const k of bk.keys()) first = Math.min(first, k);
  const last = Math.floor(nowMs / tf) * tf, bars = []; let prev = null;
  for (let b = first; b <= last; b += tf) { let bar = bk.get(b); if (!bar) { if (!prev) continue; bar = { t: b }; for (const k of keys) { const c = prev[k][3]; bar[k] = [c, c, c, c]; } } bars.push(bar); prev = bar; }
  return bars.filter(b => b.t + tf <= nowMs);
}

// One TF analysis. rows = closed price bars [{t,o,h,l,c}], oiBars = closed OI bars (modes 2-4 + OI colouring)
export function analyzeTf(cfg, rows, oiBars) {
  const n = rows.length - 1, close = rows.map(r => r.c);
  const e = ema(close, cfg.emaLen), h = hma(close, cfg.hullLen);
  const hullUp = h.map((v, i) => i > 0 && Number.isFinite(v) && Number.isFinite(h[i - 1]) ? v > h[i - 1] : null);
  const idxOf = new Map(rows.map((r, i) => [r.t, i]));
  const align = (times, arr) => { const out = new Array(rows.length).fill(NaN); times.forEach((t, k) => { const i = idxOf.get(t); if (i != null) out[i] = arr[k]; }); return out; };
  let rsiA, smaA, colors = rows.map(() => "N"), dominance = null;
  let rsiRaw;
  if (cfg.mode === 1) rsiRaw = rows.map(r => priceVal(r, cfg.priceSrc));
  const col = (k, s) => oiBars.map(b => b[k][F[s]]);
  let times = rows.map(r => r.t);
  if (cfg.mode !== 1) {
    times = oiBars.map(b => b.t);
    if (cfg.mode === 3) rsiRaw = col("oi", cfg.oiSrc);
    else if (cfg.mode === 4) { const x = col("oi", cfg.dOiSrc); rsiRaw = x.map((v, i) => (i ? v - x[i - 1] : NaN)); }
    else { const x = col("vol", cfg.volSrc); rsiRaw = x.map((v, i) => (i ? Math.max(0, v - x[i - 1]) : NaN)); }
  }
  const feed = cfg.mode === 1 ? rsiRaw : sma(rsiRaw, cfg.lookback);
  const rs = rsi(feed, cfg.rsiLen), sm = sma(rs, cfg.smaLen);
  rsiA = cfg.mode === 1 ? rs : align(times, rs); smaA = cfg.mode === 1 ? sm : align(times, sm);
  if (oiBars.length) {
    const cA = sma(oiBars.map(b => Math.max(b.ce[F[cfg.callSrc]], 0)), cfg.lookback), pA = sma(oiBars.map(b => Math.max(b.pe[F[cfg.putSrc]], 0)), cfg.lookback);
    const dom = new Map();
    oiBars.forEach((b, i) => { const t = Math.abs(cA[i]) + Math.abs(pA[i]); if (!Number.isFinite(t)) return; const d = t > 0 ? (pA[i] - cA[i]) / t * 100 : 0; dom.set(b.t, { d, s: d > cfg.neutral ? "P" : d < -cfg.neutral ? "C" : "N" }); });
    colors = rows.map(r => (dom.get(r.t) || { s: "N" }).s);
    const lastO = oiBars.length ? dom.get(oiBars[oiBars.length - 1].t) : null; dominance = lastO ? +lastO.d.toFixed(2) : null;
  }
  return { n, rows, close, ema: e, hull: h, hullUp, rsi: rsiA, sma: smaA, colors, dominance };
}

// RSI x SMA events on aligned arrays
export function findEvents(cfg, A) {
  const ev = [];
  for (let i = 1; i < A.rows.length; i++) {
    const r0 = A.rsi[i - 1], r1 = A.rsi[i], s0 = A.sma[i - 1], s1 = A.sma[i]; if (![r0, r1, s0, s1].every(Number.isFinite)) continue;
    const up = r0 <= s0 && r1 > s1, dn = r0 >= s0 && r1 < s1;
    const inOS = cfg.zoneRule === "both" ? (r0 <= cfg.os && s0 <= cfg.os) : cfg.zoneRule === "rsi" ? r0 <= cfg.os : (r0 <= cfg.os || s0 <= cfg.os);
    const inOB = cfg.zoneRule === "both" ? (r0 >= cfg.ob && s0 >= cfg.ob) : cfg.zoneRule === "rsi" ? r0 >= cfg.ob : (r0 >= cfg.ob || s0 >= cfg.ob);
    if (up && inOS) ev.push({ i, t: A.rows[i].t, type: "SMA_UP_OS", side: "CE" });
    if (dn && inOB) ev.push({ i, t: A.rows[i].t, type: "SMA_DN_OB", side: "PE" });
    if (r0 <= cfg.os && r1 > cfg.os) ev.push({ i, t: A.rows[i].t, type: "LVL_UP_OS", side: "CE" });
    if (r0 >= cfg.ob && r1 < cfg.ob) ev.push({ i, t: A.rows[i].t, type: "LVL_DN_OB", side: "PE" });
  }
  return ev;
}
// Setup trigger on the LAST closed bar: RSI crossed SMA inside the zone (arm), then RSI leaves the zone through the 70/30 line.
export function detectTrigger(cfg, A, side) {
  const n = A.rows.length - 1; if (n < 2) return { armed: false, fired: false };
  const armType = side === "PE" ? "SMA_DN_OB" : "SMA_UP_OS";
  const ev = findEvents(cfg, A).filter(e => e.type === armType && n - e.i <= cfg.armBars * 3);
  for (let k = ev.length - 1; k >= 0; k--) {
    const a = ev[k].i; let dead = false, firedAt = -1;
    for (let j = a; j <= n; j++) {
      const r = A.rsi[j], s = A.sma[j]; if (!Number.isFinite(r)) { dead = true; break; }
      const out = side === "PE" ? r < cfg.ob : r > cfg.os;
      if (out) { firedAt = j; break; }
      if (j > a && (side === "PE" ? r > s : r < s)) { dead = true; break; } // RSI crossed back over its SMA: setup cancelled
    }
    if (dead) continue;
    if (firedAt >= 0 && n - firedAt > cfg.armBars) continue;
    if (firedAt >= 0) { let back = false; for (let j = firedAt + 1; j <= n; j++) { const r = A.rsi[j]; if (Number.isFinite(r) && (side === "PE" ? r >= cfg.ob : r <= cfg.os)) { back = true; break; } } if (back) continue; }
    return { armed: firedAt < 0, fired: firedAt >= 0, firedAt, armIndex: a, armTime: A.rows[a].t, barsSinceArm: n - a, firedBars: firedAt >= 0 ? n - firedAt : null };
  }
  return { armed: false, fired: false };
}
export function pivots(rows, L = 5) {
  const hi = [], lo = [];
  for (let i = L; i < rows.length - L; i++) {
    let ph = true, pl = true; for (let j = i - L; j <= i + L; j++) { if (j === i) continue; if (rows[j].h > rows[i].h) ph = false; if (rows[j].l < rows[i].l) pl = false; }
    if (ph) hi.push({ i, v: rows[i].h }); if (pl) lo.push({ i, v: rows[i].l });
  }
  return { hi, lo };
}
// Liquidity sweep / seller SL hunt: price poked beyond a known liquidity level and CLOSED back inside.
export function detectSweep(rows, side, extraLevel, lookback) {
  const n = rows.length - 1; if (n < 12) return null;
  const pv = pivots(rows, 5), levels = [];
  if (side === "PE") { pv.hi.slice(-4).forEach(p => levels.push({ v: p.v, src: "swing high" })); if (extraLevel != null) levels.push({ v: extraLevel, src: "call OI wall" }); }
  else { pv.lo.slice(-4).forEach(p => levels.push({ v: p.v, src: "swing low" })); if (extraLevel != null) levels.push({ v: extraLevel, src: "put OI wall" }); }
  let best = null;
  for (let b = Math.max(1, n - lookback + 1); b <= n; b++) {
    const r = rows[b];
    for (const L of levels) {
      if (side === "PE" && r.h > L.v && r.c < L.v && !(pv.hi.some(p => p.i === b))) { if (!best || r.h > best.extreme) best = { bar: b, time: r.t, level: L.v, src: L.src, extreme: r.h }; }
      if (side === "CE" && r.l < L.v && r.c > L.v && !(pv.lo.some(p => p.i === b))) { if (!best || r.l < best.extreme) best = { bar: b, time: r.t, level: L.v, src: L.src, extreme: r.l }; }
    }
  }
  return best;
}

// ---------------- OI context from the live option chain ----------------
export function oiContext(rows, spot, step, cfg) {
  const ce = rows.filter(r => r.type === "CE" && r.oi > 0), pe = rows.filter(r => r.type === "PE" && r.oi > 0);
  const sorted = (a) => a.slice().sort((x, y) => y.oi - x.oi);
  const topCall = sorted(ce).slice(0, 4), topPut = sorted(pe).slice(0, 4);
  const maxCall = topCall[0] ? topCall[0].oi : 0, maxPut = topPut[0] ? topPut[0].oi : 0;
  const strong = (r, mx) => mx > 0 && r.oi >= 0.6 * mx;
  const callWalls = topCall.filter(r => strong(r, maxCall)).map(r => ({ strike: r.strike, oi: r.oi, dOi: r.changeOI })).sort((a, b) => a.strike - b.strike);
  const putWalls = topPut.filter(r => strong(r, maxPut)).map(r => ({ strike: r.strike, oi: r.oi, dOi: r.changeOI })).sort((a, b) => b.strike - a.strike);
  const band = step * cfg.wallBandMult;
  const resist = callWalls.filter(w => w.strike >= spot - step).sort((a, b) => a.strike - b.strike)[0] || null;
  const support = putWalls.filter(w => w.strike <= spot + step).sort((a, b) => b.strike - a.strike)[0] || null;
  const sum = (a, k) => a.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const callD = sum(ce, "changeOI"), putD = sum(pe, "changeOI");
  const nearRes = resist && resist.strike - spot <= band && spot - resist.strike <= step * 0.6;
  const nearSup = support && spot - support.strike <= band && support.strike - spot <= step * 0.6;
  return { callWalls, putWalls, resist, support, nearRes: !!nearRes, nearSup: !!nearSup, callChangeOI: callD, putChangeOI: putD, callOI: sum(ce, "oi"), putOI: sum(pe, "oi"), band };
}

// ---------------- confluence scoring (mirror for CE) ----------------
export function htfTrend(cfg, A) {
  if (!A || A.rows.length < 3) return { dir: "NA", bear: 0, bull: 0 };
  const n = A.rows.length - 1, c = A.close[n], e = A.ema[n], hu = A.hullUp[n];
  let bear = 0, bull = 0;
  if (Number.isFinite(e)) { if (c < e) bear++; else if (c > e) bull++; }
  if (hu === false) bear++; else if (hu === true) bull++;
  const r = A.rsi[n]; if (Number.isFinite(r)) { if (r < cfg.mid) bear++; else if (r > cfg.mid) bull++; }
  return { dir: bear >= 2 && bear > bull ? "BEAR" : bull >= 2 && bull > bear ? "BULL" : "MIXED", bear, bull, close: c, ema: e, hullUp: hu, rsi: r };
}
export function scoreSide(cfg, side, ctx) {
  const { E, C, H1, H2, oi, sweep, trig } = ctx, bear = side === "PE", n = E.rows.length - 1;
  const checks = [];
  const add = (id, label, ok, weight, detail, part) => checks.push({ id, label, ok: !!ok, part: part != null ? part : (ok ? 1 : 0), weight, detail: detail || "" });
  const rs = E.rsi[n], zoneTxt = bear ? "overbought" : "oversold";
  add("trigger", `RSI x SMA ${zoneTxt} zone cross, phir ${bear ? cfg.ob : cfg.os} line exit`, trig && trig.fired, 16, trig && trig.fired ? "trigger ho gaya" : trig && trig.armed ? `SMA cross ho gaya, ${bear ? cfg.ob : cfg.os} line cross ka wait` : "wait: RSI zone me SMA cross nahi hua");
  const domOk = bear ? E.colors[n] === "C" : E.colors[n] === "P";
  add("oi", bear ? "Call OI strong (put OI se zyada)" : "Put OI strong (call OI se zyada)", domOk, 12, E.dominance != null ? `dominance ${E.dominance}%` : "OI history ban rahi hai");
  const wallOk = bear ? oi.nearRes : oi.nearSup, wall = bear ? oi.resist : oi.support;
  add("wall", bear ? "Price strong CALL OI wall (resistance) ke paas" : "Price strong PUT OI wall (support) ke paas", wallOk, 12, wall ? `${wall.strike} wall (OI ${Math.round(wall.oi / 1000)}k)` : "strong wall nahi mila");
  const dOk = bear ? oi.callChangeOI > oi.putChangeOI : oi.putChangeOI > oi.callChangeOI;
  add("doi", bear ? "Change in OI: call writing zyada" : "Change in OI: put writing zyada", dOk, 10, `callΔ ${Math.round(oi.callChangeOI / 1000)}k / putΔ ${Math.round(oi.putChangeOI / 1000)}k`);
  const cl = E.close[n], em = E.ema[n];
  add("ema", bear ? `Price ${cfg.emaLen} EMA ke neeche close` : `Price ${cfg.emaLen} EMA ke upar close`, Number.isFinite(em) && (bear ? cl < em : cl > em), 10, Number.isFinite(em) ? `close ${cl.toFixed(1)} / EMA ${em.toFixed(1)}` : "EMA ready nahi");
  const hu = E.hullUp[n];
  add("hull", bear ? `Hull ${cfg.hullLen} red (neeche)` : `Hull ${cfg.hullLen} green (upar)`, hu != null && (bear ? hu === false : hu === true), 10, hu == null ? "Hull ready nahi" : hu ? "Hull up" : "Hull down");
  add("mid", bear ? `RSI ${cfg.mid} se neeche (bias)` : `RSI ${cfg.mid} se upar (bias)`, Number.isFinite(rs) && (bear ? rs < cfg.mid : rs > cfg.mid), 4, Number.isFinite(rs) ? `RSI ${rs.toFixed(1)}` : "");
  const h1 = H1 ? (bear ? H1.dir === "BEAR" : H1.dir === "BULL") : false, h2 = H2 ? (bear ? H2.dir === "BEAR" : H2.dir === "BULL") : false;
  add("htf1", `${cfg.htf1} trend ${bear ? "neeche" : "upar"}`, h1, 6, H1 ? H1.dir : "NA");
  add("htf2", `${cfg.htf2} trend ${bear ? "neeche" : "upar"}`, h2, 6, H2 ? H2.dir : "NA");
  let cOk = false, cDet = "NA"; if (C && C.rows.length > 2) { const cn = C.rows.length - 1, ce = C.ema[cn], chu = C.hullUp[cn], cc = C.close[cn]; const a = Number.isFinite(ce) && (bear ? cc < ce : cc > ce), b = chu != null && (bear ? chu === false : chu === true); cOk = a && b; cDet = `${cfg.confirmTf}: EMA ${a ? "ok" : "no"}, Hull ${b ? "ok" : "no"}`; }
  add("confirm", `${cfg.confirmTf} chart bhi confirm`, cOk, 6, cDet);
  add("sweep", bear ? "Upar liquidity sweep / buyers SL hunt (high todke wapas neeche)" : "Neeche liquidity sweep / sellers SL hunt (low todke wapas upar)", !!sweep, 8, sweep ? `${sweep.src} ${sweep.level.toFixed(1)} sweep` : "sweep nahi dikha");
  let got = 0, tot = 0; for (const c of checks) { tot += c.weight; got += c.weight * c.part; }
  const score = Math.round(got / tot * 100);
  const strictOk = ["trigger", "oi", "ema", "hull"].every(id => checks.find(c => c.id === id).ok) && (h1 || h2);
  const grade = score >= 80 ? "A+ STRONG" : score >= 65 ? "GOOD" : score >= 50 ? "WEAK" : "LOW";
  return { side, score, grade, checks, strictOk, passed: checks.filter(c => c.ok).length, total: checks.length };
}

export function aggregate(bars1m, tfMs) { const m = new Map(); for (const b of bars1m) { const t = Math.floor(b.t / tfMs) * tfMs, x = m.get(t); if (!x) m.set(t, { t, o: b.o, h: b.h, l: b.l, c: b.c }); else { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.c = b.c; } } return [...m.values()].sort((a, b) => a.t - b.t); }

// =====================================================================================
export function initEngine(ctx) {
  const { app, state, ticks, key, rowsWithLive, INDEXES, underlyingInfo, dhanPost, broadcast, webpush, pushSubscriptions, log, now, SNAPSHOT_DIR, readSnapshotDate, snapshotIndiaDate, isLive, vapidReady } = ctx;
  try { fs.mkdirSync(SNAPSHOT_DIR, { recursive: true }); } catch (e) {}
  const CFG_FILE = path.join(SNAPSHOT_DIR, "engine-config.json");
  let cfg = sanitizeCfg({});
  try { cfg = sanitizeCfg(JSON.parse(fs.readFileSync(CFG_FILE, "utf8"))); } catch (e) {}
  const store = new Map(); // indexKey -> {date, bars:{tf:[]}, samples:[], lock, warmed, seeded}
  const events = []; let trade = null; const seen = new Set(); const cooldown = { CE: 0, PE: 0 };
  const eventFile = d => path.join(SNAPSHOT_DIR, `engine-events-${d}.json`);
  const istMs = ms => new Date(ms + 19800000);
  const istDateS = ms => { const d = istMs(ms); return d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0"); };
  const istClock = ms => { const d = istMs(ms); return String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") + ":" + String(d.getUTCSeconds()).padStart(2, "0"); };
  const inSession = ms => { const d = istMs(ms), m = d.getUTCHours() * 60 + d.getUTCMinutes(), w = d.getUTCDay(); return w >= 1 && w <= 5 && m >= 9 * 60 + 14 && m <= 15 * 60 + 31; };
  try { events.push(...JSON.parse(fs.readFileSync(eventFile(istDateS(now())), "utf8"))); events.forEach(e => seen.add(e.key)); } catch (e) {}

  function getStore(idx) {
    const d = istDateS(now()); let s = store.get(idx);
    if (!s || s.date !== d) { s = { date: d, bars: {}, samples: [], lock: null, warmed: false, seeded: false, lastPrice: null }; for (const tf of Object.keys(TF_MS)) s.bars[tf] = []; store.set(idx, s); }
    return s;
  }
  function pushPrice(s, tsMs, px) {
    for (const [tf, ms] of Object.entries(TF_MS)) {
      const arr = s.bars[tf], b = Math.floor(tsMs / ms) * ms, last = arr[arr.length - 1];
      if (!last || last.t < b) arr.push({ t: b, o: px, h: px, l: px, c: px });
      else if (last.t === b) { last.h = Math.max(last.h, px); last.l = Math.min(last.l, px); last.c = px; }
      else { const x = arr.find(q => q.t === b); if (x) { x.h = Math.max(x.h, px); x.l = Math.min(x.l, px); x.c = px; } }
      if (arr.length > 2500) arr.splice(0, arr.length - 2500);
    }
  }
  async function seedHistory(idx) {
    const s = getStore(idx); if (s.seeded) return; s.seeded = true;
    try {
      const under = INDEXES[idx], nowMs = now(), from = new Date(nowMs + 19800000 - 4 * 86400000), fs2 = d => d.getUTCFullYear() + "-" + String(d.getUTCMonth() + 1).padStart(2, "0") + "-" + String(d.getUTCDate()).padStart(2, "0");
      const j = await dhanPost("/charts/intraday", { securityId: String(under.securityId), exchangeSegment: under.segment || "IDX_I", instrument: "INDEX", interval: "1", fromDate: fs2(from) + " 09:15:00", toDate: fs2(istMs(nowMs)) + " 15:30:00" });
      const ts = j.timestamp || j.start_Time || [], O = j.open || [], H = j.high || [], L = j.low || [], C = j.close || [];
      const rows = []; for (let i = 0; i < ts.length; i++) { let t = Number(ts[i]); if (t < 1.5e9) t += 315513000; t *= 1000; if (Number.isFinite(t) && C[i] > 0) rows.push({ t: Math.floor(t / 60000) * 60000, o: +O[i], h: +H[i], l: +L[i], c: +C[i] }); }
      if (!rows.length) throw new Error("no candles returned");
      const merge = (tf, list) => { const arr = s.bars[tf], m = new Map(arr.map(b => [b.t, b])); for (const b of list) { const x = m.get(b.t); if (!x) m.set(b.t, { ...b }); else { x.h = Math.max(x.h, b.h); x.l = Math.min(x.l, b.l); x.o = b.o; } } s.bars[tf] = [...m.values()].sort((a, b) => a.t - b.t); };
      merge("1m", rows); merge("3m", aggregate(rows, 180000)); merge("5m", aggregate(rows, 300000)); merge("15m", aggregate(rows, 900000));
      s.seedInfo = `${rows.length} one-minute candles`; log("Engine: seeded", idx, s.seedInfo);
    } catch (e) { s.seedInfo = "seed failed: " + e.message; log("Engine seed failed:", e.message); }
  }
  async function warmFromSnapshots(idx) {
    const s = getStore(idx); if (s.warmed) return; s.warmed = true;
    try {
      const recs = await readSnapshotDate(istDateS(now()), { index: idx, limit: 6000 });
      if (!recs.length) { s.warmInfo = "no snapshots yet"; return; }
      const a0 = recs[recs.length - 1]; const strikesAll = [...new Set((a0.options || []).map(o => o.strike))].sort((x, y) => x - y);
      if (!s.lock && strikesAll.length) { const atm = a0.atm != null ? a0.atm : a0.spot; let ai = 0; strikesAll.forEach((v, i) => { if (Math.abs(v - atm) < Math.abs(strikesAll[ai] - atm)) ai = i; }); s.lock = strikesAll.slice(Math.max(0, ai - cfg.lockStrikes), ai + cfg.lockStrikes + 1); }
      let nP = 0, nO = 0;
      for (const r of recs) {
        if (Number(r.spot) > 0) { pushPrice(s, r.ts, Number(r.spot)); nP++; }
        if (s.lock && Array.isArray(r.options)) { const mp = new Map(r.options.map(o => [o.strike + "|" + o.type, o])); const sm = sumLocked(s.lock, mp); if (sm) { s.samples.push({ t: r.ts, ...sm }); nO++; } }
      }
      s.warmInfo = `${nP} price + ${nO} OI points from snapshots`; log("Engine: warm", idx, s.warmInfo);
    } catch (e) { s.warmInfo = "warm failed: " + e.message; }
  }
  function sumLocked(lock, mp) { let ce = 0, pe = 0, vol = 0; for (const k of lock) { const c = mp.get(k + "|CE"), p = mp.get(k + "|PE"); if (!c || !p || !Number.isFinite(Number(c.oi)) || !Number.isFinite(Number(p.oi))) return null; ce += Number(c.oi); pe += Number(p.oi); vol += (Number(c.volume) || 0) + (Number(p.volume) || 0); } return { oi: ce + pe, ce, pe, vol }; }

  function tickSample() {
    if (!isLive()) return;
    const idx = state.indexKey, under = underlyingInfo(), s = getStore(idx), t = ticks.get(key(under.feedSegment || under.segment || "IDX_I", under.securityId)), tsNow = now();
    if (!s.seeded) seedHistory(idx); if (!s.warmed) warmFromSnapshots(idx);
    const px = t && Number(t.ltp) > 0 && tsNow - (t.ltpUpdatedAt || 0) < 20000 ? Number(t.ltp) : null;
    if (px && inSession(tsNow)) { pushPrice(s, tsNow, px); s.lastPrice = px; s.lastPriceAt = tsNow; }
    if (!inSession(tsNow) || !state.chain.rows.length) return;
    const rows = rowsWithLive(), mp = new Map(); for (const r of rows) mp.set(r.strike + "|" + r.type, r);
    if (!s.lock) { const strikes = [...new Set(rows.map(r => r.strike))].sort((a, b) => a - b), spot = Number(state.spot) || s.lastPrice; if (strikes.length && spot) { let ai = 0; strikes.forEach((v, i) => { if (Math.abs(v - spot) < Math.abs(strikes[ai] - spot)) ai = i; }); s.lock = strikes.slice(Math.max(0, ai - cfg.lockStrikes), ai + cfg.lockStrikes + 1); } }
    if (!s.lock) return; const sm = sumLocked(s.lock, mp); const last = s.samples[s.samples.length - 1];
    if (sm && (!last || tsNow - last.t >= 900)) { s.samples.push({ t: tsNow, ...sm }); if (s.samples.length > 30000) s.samples.splice(0, 5000); }
  }

  const closed = (arr, tf, nowMs) => arr.filter(b => b.t + TF_MS[tf] <= nowMs);
  function analysis() {
    const idx = state.indexKey, s = getStore(idx), nowMs = now(), under = underlyingInfo(), step = under.step || 50;
    const spot = Number(state.spot) || s.lastPrice || null; if (!spot) return null;
    const A = {}, tfNeeded = [cfg.entryTf, cfg.confirmTf, cfg.htf1, cfg.htf2];
    for (const tf of new Set(tfNeeded)) {
      const rows = closed(s.bars[tf], tf, nowMs).slice(-1200); if (!rows.length) { A[tf] = null; continue; }
      const full = tf === cfg.entryTf || tf === cfg.confirmTf;
      const oiB = s.samples.length ? buildOiBars(s.samples, TF_MS[tf], nowMs).slice(-1200) : [];
      A[tf] = analyzeTf(full ? cfg : Object.assign({}, cfg, { mode: 1 }), rows, full ? oiB : []);
    }
    const rows = rowsWithLive(), oi = rows.length ? oiContext(rows, spot, step, cfg) : { callWalls: [], putWalls: [], resist: null, support: null, nearRes: false, nearSup: false, callChangeOI: 0, putChangeOI: 0, callOI: 0, putOI: 0, band: step * cfg.wallBandMult };
    return { idx, s, nowMs, spot, step, A, rows, oi };
  }
  function evaluate(an) {
    const E = an.A[cfg.entryTf]; if (!E || E.rows.length < 3) return null;
    const C = an.A[cfg.confirmTf], H1 = htfTrend(cfg, an.A[cfg.htf1]), H2 = htfTrend(cfg, an.A[cfg.htf2]), res = {};
    for (const side of ["PE", "CE"]) {
      const trig = detectTrigger(cfg, E, side), wall = side === "PE" ? an.oi.resist : an.oi.support;
      const sweep = detectSweep(E.rows, side, wall ? wall.strike : null, cfg.sweepBars);
      res[side] = Object.assign(scoreSide(cfg, side, { E, C, H1, H2, oi: an.oi, sweep, trig }), { trig, sweep, wall });
    }
    return { E, C, H1, H2, res };
  }

  function emit(ev) {
    if (seen.has(ev.key)) return; seen.add(ev.key); ev.id = events.length + 1; events.push(ev); if (events.length > 400) events.shift();
    try { fs.writeFileSync(eventFile(istDateS(ev.ts)), JSON.stringify(events)); } catch (e) {}
    broadcast({ type: "engineEvent", event: ev });
    if (cfg.push && vapidReady() && pushSubscriptions.size) {
      const body = JSON.stringify({ title: ev.title, body: ev.body, tag: "gx-" + ev.kind + "-" + ev.side, data: { url: "/" } });
      for (const [k, sub] of pushSubscriptions) webpush.sendNotification(sub, body, { TTL: 60 }).catch(e => { if ([404, 410].includes(e.statusCode)) pushSubscriptions.delete(k); });
    }
    log("ENGINE EVENT", ev.kind, ev.side, ev.title);
  }
  const atmRow = (rows, atm, type) => rows.find(r => r.strike === atm && r.type === type) || null;

  function manage(an, ev) {
    if (!trade || trade.closed) return;
    const E = ev.E, n = E.rows.length - 1, spot = an.spot, bear = trade.side === "PE", buf = spot * cfg.slBufferPct / 100;
    const m1 = an.A["1m"] || closed(an.s.bars["1m"], "1m", an.nowMs).length && analyzeTf(Object.assign({}, cfg, { mode: 1 }), closed(an.s.bars["1m"], "1m", an.nowMs).slice(-300), []);
    const rows1 = closed(an.s.bars["1m"], "1m", an.nowMs), last3 = rows1.slice(-3), last2 = rows1.slice(-2);
    const favor = bear ? trade.entrySpot - spot : spot - trade.entrySpot;
    trade.maxFavor = Math.max(trade.maxFavor || 0, favor); trade.lastSpot = spot;
    const note = (flag, kind, title, body) => { if (trade[flag]) return; trade[flag] = true; emit({ key: `${trade.id}|${flag}`, ts: an.nowMs, kind, side: trade.side, idx: an.idx, tf: cfg.entryTf, title, body, spot, trade: { ...trade } }); };
    if (trade.maxFavor >= trade.risk && last3.length) { // trail only once 1R in favour
      const nt = bear ? Math.max(...last3.map(b => b.h)) + buf : Math.min(...last3.map(b => b.l)) - buf;
      trade.trail = bear ? Math.min(trade.trail, nt) : Math.max(trade.trail, nt); trade.status = "TRAIL";
    }
    const hitSl = bear ? spot >= trade.trail : spot <= trade.trail;
    if (hitSl) { trade.closed = true; trade.status = "EXIT"; trade.exitSpot = spot; trade.pts = +(bear ? trade.entrySpot - spot : spot - trade.entrySpot).toFixed(1); note("exitSl", "EXIT", `${trade.side} EXIT — trail/SL hit`, `${an.idx} ${spot.toFixed(1)} | ${trade.pts >= 0 ? "+" : ""}${trade.pts} pts | trade band karo`); return; }
    const t1 = trade.targets[0]; if (t1 != null && (bear ? spot <= t1 : spot >= t1)) { trade.status = "T1"; note("t1", "T1", `${trade.side} T1 hit ${t1}`, `Aadha book ya SL cost par le aao, baaki trail se hold.`); }
    const hu = E.hullUp[n], flipped = bear ? hu === true : hu === false, cl = E.close[n], em = E.ema[n], crossed = Number.isFinite(em) && (bear ? cl > em : cl < em);
    const dom = E.colors[n], oiFlip = bear ? dom === "P" : dom === "C";
    if (flipped && crossed) { trade.status = "EXIT_WARN"; note("hullEma", "EXIT_WARN", `${trade.side} EXIT WARN`, `Hull ulta flip + price ${cfg.emaLen} EMA ke ${bear ? "upar" : "neeche"} close. Profit book karo / trail tight.`); }
    else if (oiFlip && flipped) { trade.status = "EXIT_WARN"; note("oiFlip", "EXIT_WARN", `${trade.side} EXIT WARN — OI flip`, `Opposite OI strong ho gaya aur Hull flip hua. Trail tight karo.`); }
    else if (oiFlip) note("oiFlipSoft", "HOLD", `${trade.side}: OI flip ho raha hai`, `Opposite OI badh raha hai — SL trail ke saath hi hold, naya size mat badhao.`);
  }

  function openTrade(an, ev, r, side, now2) {
    const E = ev.E, bear = side === "PE", spot = an.spot, rowsE = E.rows, buf = spot * cfg.slBufferPct / 100;
    const lastN = rowsE.slice(-cfg.slBars); let ref = bear ? Math.max(...lastN.map(b => b.h)) : Math.min(...lastN.map(b => b.l));
    if (r.sweep) ref = bear ? Math.max(ref, r.sweep.extreme) : Math.min(ref, r.sweep.extreme);
    let sl = bear ? ref + buf : ref - buf; const minRisk = an.step * 0.3; if (Math.abs(sl - spot) < minRisk) sl = bear ? spot + minRisk : spot - minRisk;
    const risk = Math.abs(sl - spot), walls = bear ? an.oi.putWalls.filter(w => w.strike < spot - risk * 0.8) : an.oi.callWalls.filter(w => w.strike > spot + risk * 0.8);
    const wsort = walls.sort((a, b) => bear ? b.strike - a.strike : a.strike - b.strike);
    const targets = wsort.length ? wsort.slice(0, 2).map(w => w.strike) : [];
    while (targets.length < 2) targets.push(+(bear ? spot - risk * (targets.length ? 3 : 1.5) : spot + risk * (targets.length ? 3 : 1.5)).toFixed(1));
    const atm = (an.rows.length ? an.rows.reduce((a, b) => (!a || Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a), null).strike : null);
    const opt = atm != null ? atmRow(an.rows, atm, side) : null;
    trade = { id: `${an.idx}|${side}|${now2}`, side, idx: an.idx, tf: cfg.entryTf, entryTs: now2, entrySpot: spot, atm, optLtp: opt ? opt.ltp : null, optSl: opt && opt.ltp ? +(opt.ltp * (1 - cfg.premiumSlPct / 100)).toFixed(2) : null,
      sl: +sl.toFixed(1), trail: +sl.toFixed(1), risk: +risk.toFixed(1), targets: targets.map(t => +t.toFixed(1)), rr1: +(Math.abs(targets[0] - spot) / risk).toFixed(2), rr2: +(Math.abs(targets[1] - spot) / risk).toFixed(2), status: "HOLD", score: r.score, maxFavor: 0, closed: false };
    return trade;
  }

  function step() {
    try {
      if (!isLive()) return; tickSample();
      const an = analysis(); if (!an) return; const ev = evaluate(an); if (!ev) return;
      an.last = { ev }; lastEval = { an, ev };
      const nowMs = an.nowMs;
      for (const side of ["PE", "CE"]) {
        const r = ev.res[side], E = ev.E, n = E.rows.length - 1;
        if (r.trig.armed && cfg.watchAlerts && r.trig.armTime) emit({ key: `${an.idx}|${cfg.entryTf}|WATCH|${side}|${r.trig.armTime}`, ts: nowMs, kind: "WATCH", side, idx: an.idx, tf: cfg.entryTf, title: `${side === "PE" ? "▼ PUT" : "▲ CALL"} WATCH`, body: `RSI×SMA ${side === "PE" ? "overbought" : "oversold"} cross ho gaya — ${side === "PE" ? cfg.ob : cfg.os} line cross ka wait. Score ${r.score}`, spot: an.spot, score: r.score });
        if (!r.trig.fired) continue;
        const key2 = `${an.idx}|${cfg.entryTf}|ENTRY|${side}|${r.trig.armTime}`; if (seen.has(key2)) continue;
        const ok0 = r.score >= cfg.minScore && (!cfg.strict || r.strictOk);
        if (!ok0 && r.trig.firedBars < cfg.armBars) continue; // setup still completing — keep waiting inside the window
        if (nowMs < cooldown[side]) continue;
        const ok = r.score >= cfg.minScore && (!cfg.strict || r.strictOk);
        if (trade && !trade.closed && trade.side === side) continue;
        if (!ok) { seen.add(key2); emit({ key: key2 + "|skip", ts: nowMs, kind: "SKIP", side, idx: an.idx, tf: cfg.entryTf, title: `${side} trigger — skip (score ${r.score})`, body: `Trigger bana par setup poora nahi (${r.passed}/${r.total}). Overtrade mat karo.`, spot: an.spot, score: r.score, silent: true }); continue; }
        if (trade && !trade.closed && trade.side !== side) { trade.closed = true; trade.status = "EXIT"; emit({ key: `${trade.id}|rev`, ts: nowMs, kind: "EXIT", side: trade.side, idx: an.idx, tf: cfg.entryTf, title: `${trade.side} EXIT — ulta setup bana`, body: `Opposite side ka full setup aa gaya, purana trade band.`, spot: an.spot }); }
        const t = openTrade(an, ev, r, side, nowMs); cooldown[side] = nowMs + cfg.cooldownSec * 1000;
        const dirTxt = side === "PE" ? "PUT BUY" : "CALL BUY";
        emit({ key: key2, ts: nowMs, kind: "ENTRY", side, idx: an.idx, tf: cfg.entryTf, grade: r.grade, score: r.score, title: `${side === "PE" ? "▼" : "▲"} ${dirTxt} — ${an.idx} ${r.grade} (${r.score}%)`, body: `ATM ${t.atm} ${side}${t.optLtp ? " ₹" + t.optLtp : ""} · SL ${t.sl} · T1 ${t.targets[0]} · T2 ${t.targets[1]} · RR ${t.rr1}/${t.rr2} · ${r.passed}/${r.total} conditions`, spot: an.spot, atm: t.atm, optLtp: t.optLtp, sl: t.sl, targets: t.targets, rr: [t.rr1, t.rr2], checks: r.checks.map(c => ({ id: c.id, label: c.label, ok: c.ok })), trade: { ...t } });
      }
      manage(an, ev);
    } catch (e) { log("Engine step error:", e.stack || e.message); }
  }
  let lastEval = null;
  const timer = setInterval(step, 1000); timer.unref && timer.unref();

  function publicEngine() {
    const base = { ok: true, cfg, now: now(), index: state.indexKey, events: events.slice(-60).reverse(), trade: trade ? { ...trade } : null };
    if (!lastEval) { const s = getStore(state.indexKey); return { ...base, ready: false, info: `warm-up: ${s.seedInfo || "history seed pending"} · ${s.warmInfo || "snapshots pending"}`, warm: { seed: s.seedInfo || null, snap: s.warmInfo || null, samples: s.samples.length } }; }
    const { an, ev } = lastEval, s = an.s, E = ev.E, n = E.rows.length - 1, tfView = (A) => { if (!A) return null; const k = A.rows.length - 1; return { tf: null, close: A.close[k], ema: Number.isFinite(A.ema[k]) ? +A.ema[k].toFixed(2) : null, hullUp: A.hullUp[k], rsi: Number.isFinite(A.rsi[k]) ? +A.rsi[k].toFixed(2) : null, sma: Number.isFinite(A.sma[k]) ? +A.sma[k].toFixed(2) : null, bars: A.rows.length }; };
    const zone = Number.isFinite(E.rsi[n]) ? (E.rsi[n] <= cfg.os ? "OVERSOLD" : E.rsi[n] >= cfg.ob ? "OVERBOUGHT" : "MID") : null;
    const spot = an.spot, mapRows = []; { const strikes = [...new Set(an.rows.map(r => r.strike))].sort((a, b) => a - b); let ai = 0; strikes.forEach((v, i) => { if (Math.abs(v - spot) < Math.abs(strikes[ai] - spot)) ai = i; }); for (const k of strikes.slice(Math.max(0, ai - 10), ai + 11)) { const c = atmRow(an.rows, k, "CE"), p = atmRow(an.rows, k, "PE"); mapRows.push({ strike: k, atm: k === strikes[ai], ceOi: c ? c.oi : 0, peOi: p ? p.oi : 0, ceD: c ? c.changeOI : null, peD: p ? p.changeOI : null, ceLtp: c ? c.ltp : null, peLtp: p ? p.ltp : null, ceIv: c ? c.iv : null, peIv: p ? p.iv : null }); } }
    const atmK = mapRows.find(r => r.atm);
    const lean = (side) => ev.res[side].score;
    return { ...base, ready: true, spot, step: an.step, atm: atmK ? atmK.strike : null, analytics: state.analytics ? { pcr: state.analytics.pcr, maxPain: state.analytics.maxPain, atmIV: state.analytics.atmIV, callOIWall: state.analytics.callOIWall, putOIWall: state.analytics.putOIWall, gamma: state.analytics.interpretation } : null,
      entry: { tf: cfg.entryTf, ...tfView(E), zone, dominance: E.dominance, oiBias: E.colors[n] === "P" ? "PUT_HEAVY" : E.colors[n] === "C" ? "CALL_HEAVY" : "NEUTRAL", lastBarClock: istClock(E.rows[n].t + TF_MS[cfg.entryTf]) },
      confirm: ev.C ? { tf: cfg.confirmTf, ...tfView(ev.C) } : null,
      htf: { [cfg.htf1]: ev.H1, [cfg.htf2]: ev.H2 },
      setups: { PE: { ...pickRes(ev.res.PE) }, CE: { ...pickRes(ev.res.CE) } }, lean: { PE: lean("PE"), CE: lean("CE") },
      oi: { callWalls: an.oi.callWalls, putWalls: an.oi.putWalls, resist: an.oi.resist, support: an.oi.support, callChangeOI: an.oi.callChangeOI, putChangeOI: an.oi.putChangeOI, callOI: an.oi.callOI, putOI: an.oi.putOI, map: mapRows },
      warm: { seed: s.seedInfo || null, snap: s.warmInfo || null, samples: s.samples.length, bars: { [cfg.entryTf]: E.rows.length }, lock: s.lock ? `${s.lock[0]}–${s.lock[s.lock.length - 1]}` : null } };
  }
  function pickRes(r) { return { score: r.score, grade: r.grade, passed: r.passed, total: r.total, strictOk: r.strictOk, checks: r.checks, armed: r.trig.armed, fired: r.trig.fired, sweep: r.sweep ? { level: r.sweep.level, src: r.sweep.src } : null, wall: r.wall }; }

  app.get("/api/engine/state", (_q, res) => res.json(publicEngine()));
  app.get("/api/engine/config", (_q, res) => res.json({ ok: true, cfg, defaults: DEFAULT_CFG }));
  app.post("/api/engine/config", (req, res) => { cfg = sanitizeCfg(req.body && req.body.cfg ? req.body.cfg : req.body, cfg); try { fs.writeFileSync(CFG_FILE, JSON.stringify(cfg)); } catch (e) {} for (const s of store.values()) { s.lock = null; s.samples = []; s.warmed = false; } res.json({ ok: true, cfg }); });
  app.post("/api/engine/reset", (_q, res) => { trade = null; res.json({ ok: true }); });
  app.get("/api/engine/events", (q, res) => { const d = String(q.query.date || istDateS(now())); let arr = events; if (d !== istDateS(now())) { try { arr = JSON.parse(fs.readFileSync(eventFile(d), "utf8")); } catch (e) { arr = []; } } res.json({ ok: true, date: d, events: arr.slice().reverse() }); });

  // ---------------- AI analyst (OpenAI if key set, else local narrative) ----------------
  function narrative(p) {
    if (!p.ready) return "Engine abhi warm-up me hai. Thodi der baad dobara pao.";
    const pe = p.setups.PE, ce = p.setups.CE, lean = pe.score > ce.score + 10 ? "PUT (bearish)" : ce.score > pe.score + 10 ? "CALL (bullish)" : "neutral / mixed";
    const sd = pe.score >= ce.score ? "PE" : "CE", S = p.setups[sd], miss = S.checks.filter(c => !c.ok).slice(0, 3).map(c => c.label).join("; ");
    const t = p.trade && !p.trade.closed ? `Active ${p.trade.side}: status ${p.trade.status}, SL ${p.trade.trail}, T1 ${p.trade.targets[0]}.` : "Abhi koi active trade nahi.";
    return `Lean: ${lean}. Best side ${sd}: score ${S.score}% (${S.passed}/${S.total}). ${S.fired ? "Trigger ban chuka hai." : S.armed ? "RSI×SMA cross ho gaya, line-cross ka wait." : "Trigger abhi nahi."} ${miss ? "Missing: " + miss + "." : "Sab major conditions ok."} Resistance ${p.oi.resist ? p.oi.resist.strike : "-"}, support ${p.oi.support ? p.oi.support.strike : "-"}, PCR ${p.analytics ? p.analytics.pcr : "-"}. ${t}`;
  }
  app.get("/api/ai/status", (_q, res) => res.json({ ok: true, openai: !!process.env.OPENAI_API_KEY, model: process.env.OPENAI_MODEL || "gpt-4o-mini" }));
  app.post("/api/ai/review", async (_q, res) => {
    const p = publicEngine(); const local = narrative(p);
    if (!process.env.OPENAI_API_KEY || !p.ready) return res.json({ ok: true, source: "LOCAL_RULES", text: local });
    try {
      const brief = { index: p.index, spot: p.spot, atm: p.atm, entry: p.entry, confirm: p.confirm, htf: p.htf, setupPE: { score: p.setups.PE.score, checks: p.setups.PE.checks.map(c => [c.label, c.ok, c.detail]) }, setupCE: { score: p.setups.CE.score, checks: p.setups.CE.checks.map(c => [c.label, c.ok, c.detail]) }, walls: { resist: p.oi.resist, support: p.oi.support, callD: p.oi.callChangeOI, putD: p.oi.putChangeOI }, analytics: p.analytics, trade: p.trade, recent: p.events.slice(0, 5).map(e => e.title) };
      const r = await fetch("https://api.openai.com/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.OPENAI_API_KEY }, body: JSON.stringify({ model: process.env.OPENAI_MODEL || "gpt-4o-mini", temperature: 0.2, max_tokens: 380, messages: [{ role: "system", content: "You are an options-scalping analyst for NIFTY/SENSEX in simple Hinglish. Use ONLY the executed-data snapshot given (OI, change in OI, price, EMA, Hull, RSI/SMA, sweeps). Give: 1) direction lean, 2) which conditions are met/missing, 3) what to wait for, 4) risk (SL/trail) in 6 short lines. Never promise profit; do not invent data." }, { role: "user", content: JSON.stringify(brief) }] }) });
      const j = await r.json(); if (!r.ok) throw new Error((j.error && j.error.message) || "OpenAI error");
      res.json({ ok: true, source: "OPENAI", text: j.choices[0].message.content, local });
    } catch (e) { res.json({ ok: true, source: "LOCAL_RULES", text: local, aiError: e.message }); }
  });
  log("Engine ready — entry", cfg.entryTf, "confirm", cfg.confirmTf, "HTF", cfg.htf1, cfg.htf2);
  return { getCfg: () => cfg, step, publicEngine };
}
