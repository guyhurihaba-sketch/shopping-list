/* GH רשימת קניות חכמה - purchase cycles.
 * One file shared by the page (window.GHCycles) and the API (require).
 * Pure functions only: no storage, no network, no DOM.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GHCycles = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  var DAY = 86400000;
  var SAME_PURCHASE_MS = 6 * 3600 * 1000; // two "bought" taps within 6 hours = one purchase
  var MAX_NAME = 80;

  // "2 לחם", "x2 לחם", "2x לחם", "לחם x2", "לחם ×2", "3 יח' חלב" -> { name: "לחם", qty: 2 }
  function splitQuantity(raw) {
    var s = String(raw == null ? "" : raw).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
    var qty = 1, m;
    if ((m = /^(?:x|×)?\s*(\d{1,3})\s*(?:x|×|יח'?|יחידות)?\s+(.+)$/i.exec(s))) { qty = +m[1]; s = m[2]; }
    else if ((m = /^(.+?)\s*(?:x|×)\s*(\d{1,3})$/i.exec(s))) { s = m[1]; qty = +m[2]; }
    s = s.trim().slice(0, MAX_NAME).trim();
    return { name: s, qty: Math.min(Math.max(qty || 1, 1), 99) };
  }

  // Trim, collapse spaces, strip a quantity prefix/suffix; otherwise keep the text exactly as typed.
  function normalizeName(raw) { return splitQuantity(raw).name; }

  // Loose form for matching only ("חלב 3%" == " חלב  3% "); never stored.
  function matchKey(raw) { return normalizeName(raw).toLowerCase(); }

  // A Firebase-safe key for a product (names may hold . / # $ [ ]).
  function keyOf(raw) {
    return encodeURIComponent(matchKey(raw)).replace(/\./g, "%2E").replace(/[!'()*~]/g, function (c) {
      return "%" + c.charCodeAt(0).toString(16).toUpperCase();
    });
  }

  function cleanMember(raw) {
    var s = String(raw == null ? "" : raw).replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();
    return s.slice(0, 30);
  }

  function memberLabel(m) { return cleanMember(m) || "מישהו"; }

  function round1(n) { return Math.round(n * 10) / 10; }
  function iso(t) { return t == null ? null : new Date(t).toISOString(); }

  /* events: [{ p: product name, t: ms timestamp, m: member }]
   * returns one row per product, most urgent first. */
  function computeStats(events, now) {
    now = now == null ? Date.now() : now;
    var groups = {};
    (events || []).forEach(function (e) {
      if (!e || !e.p || !isFinite(+e.t)) return;
      var name = normalizeName(e.p);
      if (!name) return;
      var k = matchKey(name);
      (groups[k] = groups[k] || { name: name, ev: [] }).ev.push({ t: +e.t, m: cleanMember(e.m) });
    });
    var out = Object.keys(groups).map(function (k) {
      var g = groups[k];
      var ev = g.ev.sort(function (a, b) { return a.t - b.t; });
      var purchases = [];
      ev.forEach(function (e) {
        var last = purchases[purchases.length - 1];
        if (last && e.t - last.t < SAME_PURCHASE_MS) { last.t = e.t; last.m = e.m || last.m; }
        else purchases.push({ t: e.t, m: e.m });
      });
      var intervals = [];
      for (var i = 1; i < purchases.length; i++) intervals.push((purchases[i].t - purchases[i - 1].t) / DAY);
      var last = purchases[purchases.length - 1];
      var avg = intervals.length ? intervals.reduce(function (a, b) { return a + b; }, 0) / intervals.length : null;
      var expected = avg != null ? last.t + avg * DAY : null;
      var since = (now - last.t) / DAY;
      return {
        name: g.name,
        key: keyOf(g.name),
        purchaseCount: purchases.length,
        lastBought: iso(last.t),
        lastBoughtBy: memberLabel(last.m),
        daysSinceLast: round1(since),
        intervalsDays: intervals.map(round1),
        averageCycleDays: avg != null ? round1(Math.max(avg, 0.1)) : null,
        cycleStatus: intervals.length >= 2 ? "ok" : intervals.length === 1 ? "preliminary" : "none",
        expectedNext: iso(expected),
        due: expected != null && now >= expected,
        overdueDays: expected != null ? round1((now - expected) / DAY) : null
      };
    });
    out.sort(function (a, b) {
      var ra = a.averageCycleDays ? a.daysSinceLast / a.averageCycleDays : -1;
      var rb = b.averageCycleDays ? b.daysSinceLast / b.averageCycleDays : -1;
      return rb - ra || b.purchaseCount - a.purchaseCount;
    });
    return out;
  }

  /* Products that are probably out: due, not on the list, not dismissed this cycle.
   * neededNames: names currently on the list. dismissed: { key: ms }. */
  function pickHints(stats, neededNames, dismissed, cap, now) {
    now = now == null ? Date.now() : now;
    cap = cap == null ? 3 : cap;
    var onList = {};
    (neededNames || []).forEach(function (n) { onList[matchKey(n)] = true; });
    dismissed = dismissed || {};
    return (stats || []).filter(function (s) {
      if (!s.due || onList[matchKey(s.name)]) return false;
      var d = +dismissed[s.key] || 0;
      var last = Date.parse(s.lastBought);
      // a dismissal holds until the next purchase, or until one more cycle has passed
      if (d > last && now - d < s.averageCycleDays * DAY) return false;
      return true;
    }).slice(0, cap).map(function (s) {
      return { name: s.name, averageCycleDays: s.averageCycleDays, preliminary: s.cycleStatus === "preliminary",
        lastBought: s.lastBought, daysSinceLast: s.daysSinceLast, expectedNext: s.expectedNext };
    });
  }

  function cycleTextHe(s) {
    if (!s || s.averageCycleDays == null) return "";
    var d = s.averageCycleDays;
    var txt = d < 1.5 ? "כל יום בערך" : "כל " + (d >= 10 ? Math.round(d) : d) + " ימים";
    return txt + (s.cycleStatus === "preliminary" ? " (משוער)" : "");
  }

  function dateHe(isoStr) {
    if (!isoStr) return "";
    try {
      return new Date(isoStr).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" });
    } catch (e) { return isoStr.slice(0, 10); }
  }

  /* A pasted checklist ("[ ] לחם", "[x] חלב", or one product per line) -> unique products.
   * Unchecked = needed, checked = already bought. A product listed both ways counts as needed. */
  function parseChecklist(text) {
    var lines = String(text == null ? "" : text).split(/\r?\n/);
    var marked = lines.some(function (l) { return /^\s*(?:[-*•]\s*)?\[[ xX✓✔]?\]/.test(l); });
    var byKey = {}, order = [], count = 0;
    lines.forEach(function (l) {
      var m = /^\s*(?:[-*•]\s*)?\[([ xX✓✔]?)\]\s*(.*)$/.exec(l), checked = false, raw;
      if (m) { checked = /[xX✓✔]/.test(m[1]); raw = m[2]; }
      else if (marked) return;            // a title line in a checklist
      else raw = l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "");
      var q = splitQuantity(raw);
      if (!q.name || !/[\u0590-\u05FFA-Za-z]/.test(q.name)) return;
      count++;
      var k = matchKey(q.name);
      if (!byKey[k]) { byKey[k] = { name: q.name, qty: q.qty, checked: checked }; order.push(k); }
      else if (!checked && byKey[k].checked) { byKey[k].checked = false; byKey[k].qty = q.qty; }
    });
    var items = order.map(function (k) { return byKey[k]; });
    return { items: items, lines: count, needed: items.filter(function (i) { return !i.checked; }).length,
      done: items.filter(function (i) { return i.checked; }).length };
  }

  return {
    parseChecklist: parseChecklist,
    DAY: DAY, SAME_PURCHASE_MS: SAME_PURCHASE_MS,
    splitQuantity: splitQuantity, normalizeName: normalizeName, matchKey: matchKey, keyOf: keyOf,
    cleanMember: cleanMember, memberLabel: memberLabel,
    computeStats: computeStats, pickHints: pickHints, cycleTextHe: cycleTextHe, dateHe: dateHe
  };
});
