/* RariQ catalog site — client logic: ticker, search, series & issue views.
   Works from file:// and any static server: all data loads via classic
   <script> tags (no fetch), so no CORS/file-protocol issues. */
(function () {
  'use strict';

  /* ── base path, derived from this script's own URL ─────────────── */
  var BASE = '';
  (function () {
    var s = document.currentScript;
    if (s && s.src) {
      var i = s.src.indexOf('assets/site.js');
      if (i >= 0) BASE = s.src.slice(0, i);
    }
  })();

  var loaded = {};
  function loadJS(url) {
    if (loaded[url]) return loaded[url];
    loaded[url] = new Promise(function (resolve) {
      var el = document.createElement('script');
      el.src = url;
      el.onload = function () { resolve(true); };
      el.onerror = function () { resolve(false); };
      document.head.appendChild(el);
    });
    return loaded[url];
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function slugify(s) {
    var out = String(s || '').toLowerCase().normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return out || 'x';
  }
  function fmtYear(y) {
    if (y === null || y === undefined) return 'Undated';
    if (typeof y === 'number' && y < 0) return (-y) + ' BC';
    return String(y);
  }
  function fmtRange(dr) {
    if (!dr) return null;
    return fmtYear(dr[0]) + ' – ' + fmtYear(dr[1]);
  }
  function money(n) {
    var dp = n < 1 ? 4 : 2;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function fmtAsOf(iso) {
    try {
      var d = new Date(iso);
      var mon = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];
      var hh = String(d.getUTCHours()).padStart(2, '0'), mm = String(d.getUTCMinutes()).padStart(2, '0');
      return mon + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear() + ' · ' + hh + ':' + mm + ' UTC';
    } catch (e) { return iso; }
  }

  /* ── ticker ────────────────────────────────────────────────────── */
  function renderTicker() {
    var host = document.getElementById('ticker');
    if (!host || !window.RQ_SPOT) return;
    var p = window.RQ_SPOT.prices || {};
    var items = [['GOLD', p.XAU], ['SILVER', p.XAG], ['PLATINUM', p.XPT], ['PALLADIUM', p.XPD]]
      .filter(function (x) { return typeof x[1] === 'number'; })
      .map(function (x) { return '<span class="tk"><b>' + x[0] + '</b>' + money(x[1]) + ' /ozt</span>'; })
      .join('');
    host.innerHTML = '<div class="wrap">' + items +
      '<span class="asof">Spot snapshot · ' + esc(fmtAsOf(window.RQ_SPOT.asOf)) +
      ' · Source: ' + esc(window.RQ_SPOT.source) + ' · Not live</span></div>';
  }

  /* ── search ────────────────────────────────────────────────────── */
  function tokenize(q) {
    return String(q || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ')
      .filter(function (t) { return t.length > 0; });
  }
  /* Search index (go-live rework): exact-token postings in
     search/t-<pp>.js (pp = token's first 2 chars; a 1-char token is
     its own shard), whose object keys are the token dictionary for
     that prefix and whose values are delta-encoded posting lists of
     entry ids. Entries live once in search/e-<bucket>.js as
     [hashPrefix, seriesIndex, shortTitle, year, distinguisher]
     (refresh #22 added the distinguisher — the field(s) that tell an
     issue from its siblings, rendered as a sub-line on the card); the series table in
     search/sr-<bucket>.js rebuilds the full title. A query token
     prefix-expands against the dictionary, postings are unioned per
     token and intersected across tokens (AND semantics). */
  var SEARCH_STOP = { i: 1, ii: 1, iii: 1, iv: 1, v: 1, vi: 1, edition: 1, second: 1, first: 1, third: 1, and: 1, the: 1, of: 1, de: 1, la: 1, le: 1 };
  var decodedPostings = {};
  function decodePostings(shard, token, deltas) {
    var key = shard + '|' + token;
    if (decodedPostings[key]) return decodedPostings[key];
    var out = new Array(deltas.length), acc = 0;
    for (var i = 0; i < deltas.length; i++) { acc += deltas[i]; out[i] = acc; }
    decodedPostings[key] = out;
    return out;
  }
  function attachSearch() {
    var form = document.getElementById('search-form');
    var input = document.getElementById('q');
    var out = document.getElementById('results');
    if (!form || !input || !out) return;
    var seq = 0;
    function shardOfToken(t) { return t.length >= 2 ? t.slice(0, 2) : t; }
    function run() {
      var my = ++seq;
      var q = input.value.trim();
      var tokens = tokenize(q);
      if (!tokens.length) { out.innerHTML = ''; return; }
      var usable = tokens.filter(function (t) { return !SEARCH_STOP[t]; });
      if (!usable.length || !usable.some(function (t) { return t.length >= 2; })) {
        out.innerHTML = '<div class="noresult">Type at least 2 letters to search the catalog.</div>';
        return;
      }
      out.innerHTML = '<div class="noresult">Searching…</div>';
      var shards = [];
      usable.forEach(function (t) {
        var sh = shardOfToken(t);
        if (shards.indexOf(sh) < 0) shards.push(sh);
      });
      var loads = shards.map(function (sh) { return loadJS(BASE + 'search/t-' + sh + '.js'); });
      Promise.all(loads).then(function () {
        if (my !== seq) return;
        // per query token: Map(entryId -> matchedExactly)
        var perToken = usable.map(function (t) {
          var dict = (window.RQ_T || {})[shardOfToken(t)] || {};
          var map = new Map();
          Object.keys(dict).forEach(function (k) {
            if (k !== t && !(t.length >= 2 && k.indexOf(t) === 0)) return;
            var ids = decodePostings(shardOfToken(t), k, dict[k]);
            var exact = k === t;
            ids.forEach(function (id) { if (!map.has(id) || exact) map.set(id, exact); });
          });
          return map;
        });
        if (perToken.some(function (m) { return m.size === 0; })) {
          out.innerHTML = '<div class="noresult">No catalog matches for “' + esc(q) + '”. Try a series name (e.g. Morgan Dollar), a denomination, or a catalog number.</div>';
          return;
        }
        perToken.sort(function (a, b) { return a.size - b.size; });
        var hits = [];
        perToken[0].forEach(function (exact0, id) {
          var exactCount = exact0 ? 1 : 0;
          for (var i = 1; i < perToken.length; i++) {
            if (!perToken[i].has(id)) return;
            if (perToken[i].get(id)) exactCount++;
          }
          hits.push([exactCount, id]);
        });
        hits.sort(function (a, b) { return b[0] - a[0] || a[1] - b[1]; });
        if (!hits.length) {
          out.innerHTML = '<div class="noresult">No catalog matches for “' + esc(q) + '”. Try a series name (e.g. Morgan Dollar), a denomination, or a catalog number.</div>';
          return;
        }
        var total = hits.length;
        var top = hits.slice(0, 60);
        var BUCKET = 8192;
        var eBuckets = [];
        top.forEach(function (h) {
          var b = Math.floor(h[1] / BUCKET);
          if (eBuckets.indexOf(b) < 0) eBuckets.push(b);
        });
        Promise.all(eBuckets.map(function (b) { return loadJS(BASE + 'search/e-' + b + '.js'); })).then(function () {
          if (my !== seq) return;
          var entries = top.map(function (h) {
            var b = Math.floor(h[1] / BUCKET);
            return (window.RQ_E || {})[b][h[1] - b * BUCKET];
          });
          var sBuckets = [];
          entries.forEach(function (e) {
            var b = Math.floor(e[1] / BUCKET);
            if (sBuckets.indexOf(b) < 0) sBuckets.push(b);
          });
          Promise.all(sBuckets.map(function (b) { return loadJS(BASE + 'search/sr-' + b + '.js'); })).then(function () {
            if (my !== seq) return;
            var html = top.map(function (h, i) {
              var e = entries[i];
              var sb = Math.floor(e[1] / BUCKET);
              var srec = (window.RQ_SR || {})[sb][e[1] - sb * BUCKET];
              var title = e[2] + ' — ' + srec[1] + ' (' + fmtYear(e[3]) + ')';
              return '<a class="result" href="' + BASE + 'issue.html?k=' + encodeURIComponent(srec[0]) +
                '&id=' + encodeURIComponent(e[0]) + '"><span class="rt">' + esc(title) + '</span>' +
                (e[4] ? '<span class="rm">' + esc(e[4]) + '</span>' : '') + '</a>';
            }).join('');
            if (total > 60) html += '<div class="noresult">Showing first 60 of ' + total + ' matches — add more words to narrow it down.</div>';
            out.innerHTML = html;
          });
        });
      });
    }
    form.addEventListener('submit', function (ev) { ev.preventDefault(); run(); });
    var deb = null;
    input.addEventListener('input', function () { clearTimeout(deb); deb = setTimeout(run, 220); });
  }

  /* ── shared: load a series record ──────────────────────────────── */
  /* Data shards (go-live rework): series for a key live in
     data/b-<prefix>.js, spilling into b-<prefix>-2.js, … parts of
     ~32 MB; parts are probed in order. Estimate/FMV tuples repeated
     within a file are interned in that file's dictionary
     (window.RQ_BD[<part name>]) and expanded back here, so the rest
     of the client sees the original tuple shape. A series too big
     for one file is a stub with {chunks: N}; its issues arrive in
     data/c-<key>-<i>.js chunks, each with its own dictionary
     (window.RQ_CD[<key>#<i>]), concatenated in order. */
  function expandInterned(holder, dict) {
    if (!holder || !dict) return;
    holder.issues.forEach(function (it) {
      if (typeof it[14] === 'number') it[14] = dict.e[it[14]];
      if (typeof it[16] === 'number') it[16] = dict.f[it[16]];
    });
  }
  function loadSeries(k) {
    if (!k) return Promise.resolve(null);
    var pp = k.slice(0, 2);
    function finish(rec, dict) {
      expandInterned(rec, dict);
      if (rec && rec.chunks) {
        var n = rec.chunks, loads = [], i;
        for (i = 0; i < n; i++) loads.push(loadJS(BASE + 'data/c-' + k + '-' + i + '.js'));
        return Promise.all(loads).then(function () {
          var all = [];
          for (var i = 0; i < n; i++) {
            var ck = k + '#' + i;
            var holder = { issues: (window.RQ_C || {})[ck] || [] };
            expandInterned(holder, (window.RQ_CD || {})[ck]);
            all = all.concat(holder.issues);
          }
          rec.issues = all;
          delete rec.chunks;
          return rec;
        });
      }
      return rec;
    }
    function tryPart(n) {
      var name = n === 1 ? 'b-' + pp : 'b-' + pp + '-' + n;
      return loadJS(BASE + 'data/' + name + '.js').then(function (ok) {
        if (!ok) return null;
        var rec = (window.RQ_B || {})[k] || null;
        if (rec) return finish(rec, (window.RQ_BD || {})[name]);
        if (n >= 32) return null;
        return tryPart(n + 1);
      });
    }
    return tryPart(1);
  }
  var KIND_LABEL = { coin: 'Coins', banknote: 'Banknotes', bullion: 'Bullion', token: 'Tokens', memorabilia: 'Memorabilia' };
  function crumbFor(s) {
    return '<div class="crumb"><a href="' + BASE + 'index.html">Home</a> › ' +
      '<a href="' + BASE + 'browse/' + s.kind + '/index.html">' + esc(KIND_LABEL[s.kind] || s.kind) + '</a> › ' +
      '<a href="' + BASE + 'browse/' + s.kind + '/' + slugify(s.country) + '.html">' + esc(s.country) + '</a> › ' +
      esc(s.seriesDisplay || s.series) + '</div>';
  }
  /* issue tuple: 0 denom,1 year,2 mintMark,3 variety,4 metal,5 weight,
     6 finish,7 weightUnit,8 catalogNumber (attribution number; rendered
     labeled by its own system — Fuld/Judd/HK/Pick/Friedberg/PCGS/NGC/
     Numista N#/Krause/RPC — via catRef),9 district,10 dateRange,
     11 source,12 hash,13 reviewStatus,14 estimate[low,high,confidence,
     meltBased,basis],15 photos[[thumb,full,source,license,attribution,
     pageUrl,side],...],16 fmv[[label,value],asOf,confidence,basis]
     reduced by the generator to a SINGLE headline entry (the
     raw-ungraded guide figure, or the sole bucket; multi-bucket FMVs
     with no raw-ungraded bucket are not shipped at all),
     17 cleanDenomination,18 cleanVariety,
     19 always null — per-grade estimate values are NEVER shipped
     (escalation, Dec 3, 2026: public pages show facts + headline only),
     20 fantasy flag (1 when the catalog's own record identifies the
     piece as fantasy — unofficial, no legal-tender status),
     21 catalogRefs (structured attribution numbers by system:
     {pcgs,ngc,judd,fuld,hk,pick,friedberg,krause,numista,rpc,gsid},
     value a string or an array of strings), 22 printer, 23 engraver,
     24 designer, 25 pmgPop summary {t:total graded, p1:population-1
     flag, asOf, src, g:{grade:count}} (PMG Population Report facts),
     26 typeClass (the source's own class for the piece),
     27 sales [total, [[price, grade, service, dateISO, venue], ...]]
     — actual realized sales lines for this issue (Refresh #32):
     evidence display only, never a value; capped at the 10 most
     recent by the printer join, total = all recorded sales */
  function issueTitle(s, it) {
    /* Refresh #22: the mint mark rides in the title when the issue
       carries one — issue-page H1/title parity with the search-card
       distinguishers (e.g. "1 Dollar · D — Morgan Dollar (1891)"). */
    return (it[17] || it[0]) + (it[18] ? ' · ' + it[18] : '') +
      (it[2] ? ' · ' + it[2] : '') +
      ' — ' + (s.seriesDisplay || s.series) + ' (' + fmtYear(it[1]) + ')';
  }

  /* ── catalog references (attribution numbers) ─────────────────── */
  /* A row's catalog number names its own system in its prefix where
     it carries one (Fuld, Judd, HK, Pick, Friedberg, PCGS, NGC,
     Numista N#, Krause KM, RPC's RIC/RRC). Render it labeled by that
     system; a value with no system marker renders bare. Only values
     the row actually carries are shown — an empty slot stays empty. */
  var CATREF_SYSTEMS = [
    [/^Fuld[\s#-]*(.*)$/, 'Fuld', 1],
    [/^Judd[\s#-]*(.*)$/, 'Judd', 1],
    [/^HK[-\s]?\d/, 'HK', 0],
    [/^Pick[\s#-]*(.*)$/, 'Pick', 1],
    [/^Friedberg[\s#-]*(.*)$/, 'Friedberg', 1],
    [/^Fr[-\s#](\d.*)$/, 'Friedberg', 1],
    [/^PCGS[\s#-]*(.*)$/, 'PCGS', 1],
    [/^NGC[\s#-]*(.*)$/, 'NGC', 1],
    [/^N#\s*(.*)$/, 'Numista N#', 1],
    [/^Numista[\s#-]*(.*)$/, 'Numista N#', 1],
    [/^KM[.#\s]/, 'Krause', 0],
    [/^ric\./, 'RPC · RIC', 0],
    [/^rrc-/, 'RPC · RRC', 0]
  ];
  function catRef(raw) {
    if (!raw) return null;
    var v = String(raw);
    for (var i = 0; i < CATREF_SYSTEMS.length; i++) {
      var m = v.match(CATREF_SYSTEMS[i][0]);
      if (m) return { sys: CATREF_SYSTEMS[i][1], val: CATREF_SYSTEMS[i][2] ? (m[1] || v) : v };
    }
    return { sys: null, val: v };
  }
  function catRefText(raw) {
    var r = catRef(raw);
    if (!r) return '';
    return r.sys ? r.sys + ' · ' + r.val : r.val;
  }
  /* Structured catalogRefs (tuple 21): each system key renders under
     its own label; a value may be one number or several. The legacy
     catalogNumber (tuple 8) joins the list when it is not already
     carried in the structured refs. */
  var CATREFS_LABEL = {
    pcgs: 'PCGS', ngc: 'NGC', judd: 'Judd', fuld: 'Fuld', hk: 'HK',
    pick: 'Pick', friedberg: 'Friedberg', krause: 'Krause',
    numista: 'Numista N#', rpc: 'RPC', gsid: 'GSID'
  };
  function catRefsList(it) {
    var out = [], seen = {};
    function push(sys, val) {
      var key = (sys || '') + '|' + val;
      if (!seen[key]) { seen[key] = 1; out.push({ sys: sys, val: val }); }
    }
    var refs = it[21];
    if (refs) {
      Object.keys(CATREFS_LABEL).forEach(function (k) {
        if (refs[k] === undefined || refs[k] === null) return;
        var vals = Array.isArray(refs[k]) ? refs[k] : [refs[k]];
        vals.forEach(function (v) { if (v !== null && v !== '') push(CATREFS_LABEL[k], String(v)); });
      });
      Object.keys(refs).forEach(function (k) {
        if (CATREFS_LABEL[k]) return;
        var vals = Array.isArray(refs[k]) ? refs[k] : [refs[k]];
        vals.forEach(function (v) { if (v !== null && v !== '') push(k, String(v)); });
      });
    }
    if (it[8]) {
      var legacy = catRef(it[8]);
      var dup = out.some(function (r) { return r.val === legacy.val; });
      if (!dup) push(legacy.sys, legacy.val);
    }
    return out;
  }

  /* ── series view: a stack of type cards ───────────────────────── */
  /* One card per type (denomination + variety) in the series, every
     fact visible without clicking: title bar with the date span, the
     type's own photos (obverse/reverse) from the RariQ library, a
     facts block, per-issue HEADLINE values only on the right (no
     per-grade breakdown anywhere — escalation, Dec 3, 2026), and
     a spec strip along the bottom. */
  function issueYearKey(it) {
    if (it[1] !== null && it[1] !== undefined) return it[1];
    if (it[10]) return it[10][0];
    return null;
  }
  function sortIssues(issues) {
    return issues.slice().sort(function (a, b) {
      var ya = issueYearKey(a), yb = issueYearKey(b);
      ya = ya === null ? 1e9 : ya; yb = yb === null ? 1e9 : yb;
      return ya - yb || ((a[17] || a[0]) < (b[17] || b[0]) ? -1 : 1);
    });
  }
  /* Refresh #23 FULL (Brendon, Dec 7, 2026): RariQ's promise is a
     VALUE a collector can trust, never a range as the headline.
     moneyHeadline returns the single headline for an estimate row:
     the row's own figure when it is single (low == high); otherwise,
     when the row carries the repair grid, the grid's first cell with
     its grade (a grid-derived single value); otherwise null — a
     genuine spread with no grid gets NO numeric headline, and the
     spread may appear only in detail text (see pricePanel). */
  function moneyHeadline(est, grid) {
    if (!est) return null;
    if (est[0] === est[1]) return { text: money(est[0]), grade: null };
    if (grid && grid.length) return { text: money(grid[0][1]), grade: grid[0][0] };
    return null;
  }
  function cardPhotos(group) {
    var cands = [];
    group.forEach(function (it) {
      (it[15] || []).forEach(function (p) { cands.push({ p: p, year: it[1], dr: it[10] }); });
    });
    if (!cands.length) {
      return '<div class="tc-nophoto"><div class="pp-title">No photo yet</div>' +
        '<div class="pp-text">RariQ shows each type’s own photo from its photo library — never a stand-in.</div></div>';
    }
    var picked = [];
    var obv = cands.filter(function (c) { return c.p[6] === 'obverse'; })[0];
    var rev = cands.filter(function (c) { return c.p[6] === 'reverse'; })[0];
    if (obv) picked.push(obv);
    if (rev && rev !== obv) picked.push(rev);
    for (var i = 0; i < cands.length && picked.length < 2; i++) {
      if (picked.indexOf(cands[i]) < 0) picked.push(cands[i]);
    }
    return '<div class="tc-photos">' + picked.map(function (c) {
      var p = c.p;
      var when = c.year !== null && c.year !== undefined ? fmtYear(c.year) + ' issue'
        : (c.dr ? fmtRange(c.dr) + ' issue' : 'Issue photo');
      return '<figure class="tc-fig"><a href="' + esc(p[1]) + '" target="_blank" rel="noopener">' +
        '<img src="' + esc(p[0]) + '" alt="Photo of this type" loading="lazy"></a>' +
        '<figcaption>' + esc(when) + (p[6] ? ' · ' + esc(p[6]) : '') + '<br>Photo: ' +
        esc(p[2] || 'RariQ photo library') + (p[3] ? ' · ' + esc(p[3]) : '') +
        (p[4] ? ' · ' + esc(p[4]) : '') +
        (p[5] ? ' · <a href="' + esc(p[5]) + '" target="_blank" rel="noopener">Source</a>' : '') +
        '</figcaption></figure>';
    }).join('') + '</div>';
  }
  function cardValues(group, k) {
    /* Refresh #22 (label-diagnosis §6b): labels are PER ROW. The old
       blanket footer printed the estimate label under every card with
       any value — including FMV-only cards. Now FMV rows keep their
       inline "RariQ Fair Market Value", estimate rows carry a per-row
       "RariQ market estimate" tag, and the full estimate footnote is
       emitted only when the card contains at least one estimate row. */
    var hasFmv = false, hasEstimate = false, hasStdEstimate = false, hasT4Estimate = false;
    var rows = sortIssues(group).map(function (it) {
      var label = it[10] ? fmtRange(it[10]) : fmtYear(it[1]);
      if (it[2]) label += ' · ' + it[2];
      var head = '<a class="cv-y" href="' + BASE + 'issue.html?k=' + encodeURIComponent(k) +
        '&id=' + encodeURIComponent(it[12]) + '">' + esc(label) + '</a>';
      if (it[16]) {
        hasFmv = true;
        var fg = it[16][0];
        /* FMV ships as a single headline entry only. */
        var hg = fg[0];
        return '<div class="cv-row">' + head + '<span class="cv-vals">' +
          (hg[0] ? '<span class="cv-g">' + esc(hg[0]) + '</span> ' : '') + '<b>' + money(hg[1]) +
          '</b> <span class="cv-conf">RariQ Fair Market Value</span></span></div>';
      }
      if (it[14]) {
        hasEstimate = true;
        /* Refresh #22: a T4 melt-floor row (slot 14 6th element) gets
           its own per-row tag; standard estimate rows keep theirs. */
        var isT4 = !!it[14][5];
        if (isT4) hasT4Estimate = true; else hasStdEstimate = true;
        var conf = it[14][2] ? it[14][2].charAt(0).toUpperCase() + it[14][2].slice(1) : '';
        /* Hot-fix Dec 14, 2026: this variable must NOT be named head —
           head above is the year-link HTML for this row, and var is
           function-scoped, so reusing the name overwrote the link with
           the headline object/null, printing "null" (spread estimates)
           or "[object Object]" (single-figure estimates) in its place. */
        var hl = moneyHeadline(it[14], it[19]);
        return '<div class="cv-row">' + head + '<span class="cv-vals">' +
          (hl ? (hl.grade ? '<span class="cv-g">' + esc(hl.grade) + '</span> ' : '') + '<b>' + hl.text + '</b> ' : '<span class="cv-conf">Estimate range: ' + money(it[14][0]) + ' – ' + money(it[14][1]) + '.</span> ') +
          '<span class="cv-conf">' + esc(isT4 ? 'RariQ estimate — T4 melt floor' : 'RariQ market estimate') + '</span>' +
          (conf ? ' <span class="cv-conf">' + esc(conf) + '</span>' : '') + '</span></div>';
      }
      return '<div class="cv-row">' + head + '<span class="cv-none">No value published yet</span></div>';
    }).join('');
    /* Refresh #22: the footnote lists each DISTINCT estimate label
       present among the card's estimate rows, each once. */
    var footLabels = [];
    if (hasStdEstimate) footLabels.push(ESTIMATE_LABEL_SHORT);
    if (hasT4Estimate) footLabels.push(T4_LABEL);
    return '<div class="tc-values"><div class="tc-vtitle">Values in USD</div>' + rows +
      (hasEstimate ? '<div class="tc-vfoot">' + footLabels.map(function (l) { return esc(l) + '.'; }).join(' ') + '</div>' : '') +
      '</div>';
  }
  function typeCard(name, group, k) {
    var years = group.map(issueYearKey).filter(function (y) { return y !== null; });
    var ends = group.map(function (it) {
      return it[10] ? it[10][1] : it[1];
    }).filter(function (y) { return y !== null && y !== undefined; });
    var span = years.length
      ? (Math.min.apply(null, years) === Math.max.apply(null, ends)
        ? fmtYear(Math.min.apply(null, years))
        : fmtYear(Math.min.apply(null, years)) + ' – ' + fmtYear(Math.max.apply(null, ends)))
      : 'Undated';
    var vintages = {};
    group.forEach(function (it) {
      var key = it[1] !== null && it[1] !== undefined ? 'y' + it[1]
        : (it[10] ? 'r' + it[10][0] + '-' + it[10][1] : 'u');
      vintages[key] = 1;
    });
    var mints = [];
    var allRefs = [];
    group.forEach(function (it) {
      catRefsList(it).forEach(function (r) {
        if (!allRefs.some(function (x) { return x.sys === r.sys && x.val === r.val; })) allRefs.push(r);
      });
      if (it[2] && mints.indexOf(it[2]) < 0) mints.push(it[2]);
    });
    var facts = [];
    if (allRefs.length) {
      var oneSys = allRefs[0].sys && allRefs.every(function (r) { return r.sys === allRefs[0].sys; });
      if (oneSys) {
        var vals = allRefs.map(function (r) { return r.val; });
        if (vals.length === 1) facts.push('<div><span>' + esc(allRefs[0].sys) + '</span>' + esc(vals[0]) + '</div>');
        else if (vals.length <= 3) facts.push('<div><span>' + esc(allRefs[0].sys) + '</span>' + esc(vals.join(', ')) + '</div>');
        else facts.push('<div><span>' + esc(allRefs[0].sys) + '</span>' + esc(vals[0]) + ' … (' + vals.length + ' by year)</div>');
      } else {
        var texts = allRefs.map(function (r) { return r.sys ? r.sys + ' · ' + r.val : r.val; });
        if (texts.length === 1) facts.push('<div><span>Catalog №</span>' + esc(texts[0]) + '</div>');
        else if (texts.length <= 3) facts.push('<div><span>Catalog №</span>' + esc(texts.join(', ')) + '</div>');
        else facts.push('<div><span>Catalog №</span>' + esc(texts[0]) + ' … (' + texts.length + ' by year)</div>');
      }
    }
    var printers = [], classes = [];
    group.forEach(function (it) {
      if (it[22] && printers.indexOf(it[22]) < 0) printers.push(it[22]);
      if (it[26] && classes.indexOf(it[26]) < 0) classes.push(it[26]);
    });
    if (printers.length === 1) facts.push('<div><span>Printer</span>' + esc(printers[0]) + '</div>');
    if (classes.length === 1) facts.push('<div><span>Class</span>' + esc(classes[0]) + '</div>');
    facts.push('<div><span>Vintages</span>' + Object.keys(vintages).length + '</div>');
    if (group.length !== Object.keys(vintages).length) {
      facts.push('<div><span>Catalogued issues</span>' + group.length + '</div>');
    }
    if (mints.length) facts.push('<div><span>Mint marks</span>' + esc(mints.join(', ')) + '</div>');
    var metals = [];
    var weights = [];
    group.forEach(function (it) {
      if (it[4] && metals.indexOf(it[4]) < 0) metals.push(it[4]);
      if (it[5]) {
        var w = it[5] + (it[7] ? ' ' + it[7] : '');
        if (weights.indexOf(w) < 0) weights.push(w);
      }
    });
    var specBits = [];
    if (metals.length) specBits.push(esc(metals.join(', ')));
    if (weights.length === 1) specBits.push(esc(weights[0]));
    var spec = specBits.length ? '<div class="tc-spec">' + specBits.join(' &nbsp;·&nbsp; ') + '</div>' : '';
    var fanBadge = group.some(function (it) { return it[20]; })
      ? ' <span class="fan-badge">Fantasy issue — unofficial · no legal-tender status</span>' : '';
    return '<article class="type-card">' +
      '<div class="tc-head"><span class="tc-name">' + esc(name) + fanBadge + '</span>' +
      '<span class="tc-years">' + esc(span) + '</span></div>' +
      '<div class="tc-body">' + cardPhotos(group) +
      '<div class="tc-facts">' + facts.join('') + '</div>' +
      cardValues(group, k) + '</div>' + spec + '</article>';
  }
  function renderSeries() {
    var host = document.getElementById('series-view');
    if (!host) return;
    var k = new URLSearchParams(location.search).get('k');
    loadSeries(k).then(function (s) {
      if (!s) { host.innerHTML = '<p class="noresult">Series not found.</p>'; return; }
      document.title = (s.seriesDisplay || s.series) + ' values & catalog · ' + s.country + ' | RariQ';
      var groups = new Map();
      s.issues.forEach(function (it) {
        var name = (it[17] || it[0]) + (it[18] || it[3] ? ' — ' + (it[18] || it[3]) : '');
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(it);
      });
      var names = Array.from(groups.keys()).sort(function (a, b) {
        var ga = groups.get(a), gb = groups.get(b);
        var ya = Math.min.apply(null, ga.map(issueYearKey).filter(function (y) { return y !== null; }).concat([1e9]));
        var yb = Math.min.apply(null, gb.map(issueYearKey).filter(function (y) { return y !== null; }).concat([1e9]));
        return ya - yb || (a < b ? -1 : 1);
      });
      /* Client-side pagination (escalation, Dec 3, 2026): 100 issues
         per page, prev/next + page indicator, NO view-all. The flat
         ordered issue list (type-group order, issues sorted within
         each group) is sliced per page and re-grouped for cards, so
         even a 20k-issue mega-series never renders all its records
         into one page. */
      var PAGE_SIZE = 100;
      var flat = [];
      names.forEach(function (name) {
        sortIssues(groups.get(name)).forEach(function (it) { flat.push({ name: name, it: it }); });
      });
      var totalPages = Math.max(1, Math.ceil(flat.length / PAGE_SIZE));
      var curPage = 0;
      function drawPage() {
        var slice = flat.slice(curPage * PAGE_SIZE, (curPage + 1) * PAGE_SIZE);
        var pageGroups = new Map();
        slice.forEach(function (e) {
          if (!pageGroups.has(e.name)) pageGroups.set(e.name, []);
          pageGroups.get(e.name).push(e.it);
        });
        var cards = Array.from(pageGroups.keys()).map(function (name) {
          return typeCard(name, pageGroups.get(name), k);
        }).join('');
        var pager = '';
        if (totalPages > 1) {
          var from = curPage * PAGE_SIZE + 1, to = Math.min(flat.length, (curPage + 1) * PAGE_SIZE);
          pager = '<div class="pager">' +
            (curPage > 0 ? '<a href="#" data-spage="' + (curPage - 1) + '">‹ Prev</a>' : '<span class="cur">‹ Prev</span>') +
            '<span class="cur">Page ' + (curPage + 1) + ' of ' + totalPages + '</span>' +
            (curPage < totalPages - 1 ? '<a href="#" data-spage="' + (curPage + 1) + '">Next ›</a>' : '<span class="cur">Next ›</span>') +
            '<span>Showing issues ' + from + '–' + to + ' of ' + flat.length + '</span></div>';
        }
        host.innerHTML = crumbFor(s) +
          '<div class="issue-head"><h1>' + esc(s.seriesDisplay || s.series) + '</h1>' +
          '<div class="sub">' + esc(s.country) + ' · ' + esc(KIND_LABEL[s.kind] || s.kind) + ' · ' +
          s.issues.length + ' catalogued issue' + (s.issues.length === 1 ? '' : 's') +
          ' in ' + names.length + ' type' + (names.length === 1 ? '' : 's') + '</div></div>' +
          pager +
          '<div class="type-stack">' + cards + '</div>' +
          pager +
          '<p class="prov">Catalog data: RariQ — RariQ’s own catalog, built from lawful published sources.</p>';
        Array.prototype.forEach.call(host.querySelectorAll('[data-spage]'), function (a) {
          a.addEventListener('click', function (ev) {
            ev.preventDefault();
            curPage = parseInt(a.getAttribute('data-spage'), 10) || 0;
            drawPage();
            host.scrollIntoView();
          });
        });
      }
      drawPage();
    });
  }

  /* ── issue view ────────────────────────────────────────────────── */
  var SPOT_BY_METAL = { Gold: 'XAU', Silver: 'XAG', Platinum: 'XPT', Palladium: 'XPD' };
  function parseWeightOz(weight, unit) {
    if (!weight) return null;
    var m = String(weight).trim().match(/^(\d+(?:\.\d+)?|\d+\/\d+)\s*(oz|g|kg)?$/i);
    if (!m) return null;
    var v = m[1].indexOf('/') >= 0
      ? parseFloat(m[1].split('/')[0]) / parseFloat(m[1].split('/')[1])
      : parseFloat(m[1]);
    var u = (m[2] || unit || 'oz').toLowerCase();
    if (u === 'oz' || u === 'troy') return v;
    if (u === 'g') return v / 31.1034768;
    if (u === 'kg') return v * 32.15074657;
    return null;
  }
  var SOURCE_NAMES = {
    ocre: 'Nomisma OCRE', pella: 'Nomisma PELLA', crro: 'Nomisma CRRO', sco: 'Nomisma SCO',
    pco: 'Nomisma PCO', bigr: 'Nomisma BIGR', agco: 'Nomisma AGCO', coi: 'Nomisma COI',
    lco: 'Nomisma LCO', iacb: 'Nomisma IACB', oscar: 'OSCAR (Swiss National Museum)',
    wikidata: 'Wikidata', ecb: 'European Central Bank', ecb_national: 'European Central Bank (national sides)',
    cnb: 'Czech National Bank', 'au-determination': 'Australian Government currency determinations',
    hayleybug: 'Hayleybug Mint (maker’s published specs)', goldback: 'Goldback Inc. (issuer’s published specs)',
    germania: 'Germania Mint (maker’s published specs)', monarch: 'Monarch Precious Metals (maker’s published specs)',
    bison: 'Bison Bullion (maker’s published specs)', silvernotes: 'Silver-note issuers (published specs)',
    vam: 'Greysheet variety checklist (facts only)', 'pre-federal': 'Red Book checklist (facts only)',
    'us-mint': 'United States Mint (published specifications)', boe: 'Banco de España — Boletín Oficial del Estado',
    mof: 'Japan Ministry of Finance (published specifications)', denmark: 'Danmarks Nationalbank',
    norges: 'Norges Bank', boc: 'Bank of Canada', rba: 'Reserve Bank of Australia'
  };
  /* Refresh #23 (SPEC_NOTES item 1, Brendon's Dec 4, 2026 call): the
     long estimate sentence no longer renders anywhere. Estimates are
     labeled with the short label here plus the Terms statement. */
  var ESTIMATE_LABEL_SHORT = 'RariQ market estimate';
  /* Refresh #22: T4 melt-floor estimate rows (slot 14, 6th element)
     carry their own verbatim label, shown instead of the short label. */
  var T4_LABEL = 'RariQ estimate — T4 melt floor (per-issue published spec)';
  function meltInfo(it) {
    var sym = SPOT_BY_METAL[it[4] || ''];
    var oz = parseWeightOz(it[5], it[7]);
    if (sym && oz && window.RQ_SPOT && typeof window.RQ_SPOT.prices[sym] === 'number') {
      return { melt: oz * window.RQ_SPOT.prices[sym], oz: oz, spot: window.RQ_SPOT.prices[sym] };
    }
    return null;
  }
  /* Display doctrine: the headline is the GOING value only —
     (a) RariQ Fair Market Value (expert value set from the whole
         market — realized sales, listings, guides, melt — and served
         from the weekly release) when one exists;
     (b) otherwise the labeled RariQ market estimate, verbatim label,
         confidence and figure range;
     (c) otherwise NO value at all. Melt is never a headline except
         where melt IS the going value (generic bullion — those issues
         carry a melt-based estimate, shown as the estimate); anywhere
         else melt appears at most as a footnote. */
  function pricePanel(it) {
    var mi = meltInfo(it);
    var meltFoot = '';
    if (mi) {
      meltFoot = '<div class="melt-detail">Metal content (melt) value: ' + money(mi.melt) +
        ' — ' + esc(it[5]) + ' (' + mi.oz.toLocaleString('en-US', { maximumFractionDigits: 4 }) +
        ' troy oz ' + esc(it[4]) + ') × spot ' + money(mi.spot) + '/ozt, snapshot of ' +
        esc(fmtAsOf(window.RQ_SPOT.asOf)) + ' (source: ' + esc(window.RQ_SPOT.source) +
        '). Melt is a floor, not a market price.</div>';
    }
    if (it[16]) {
      var fg = it[16][0], fAsOf = it[16][1], fConf = it[16][2], fBasis = it[16][3];
      /* FMV ships as a single headline entry only — no by-grade block. */
      var fHead = '<div class="melt-big">' + money(fg[0][1]) + '</div>' +
        (fg[0][0] ? '<div class="melt-detail">' + esc(fg[0][0]) + '.</div>' : '');
      return '<div class="panel"><h2>RariQ Price Guide</h2>' + fHead +
        '<div class="melt-detail"><b>RariQ Fair Market Value</b> — set by RariQ’s expert ' +
        'method from the whole market: realized sales, current listings, published guides ' +
        'and melt.' +
        (fAsOf ? ' Weekly release · as of ' + esc(fmtAsOf(fAsOf)) + '.' : '') +
        (fConf ? ' Confidence: ' + esc(fConf.charAt(0).toUpperCase() + fConf.slice(1)) + '.' : '') +
        '</div>' +
        (fBasis ? '<div class="melt-detail">' + esc(fBasis) + '</div>' : '') +
        meltFoot + '</div>';
    }
    var est = it[14];
    if (est) {
      var conf = est[2] ? est[2].charAt(0).toUpperCase() + est[2].slice(1) : '';
      /* Refresh #23 (SPEC_NOTES item 2): when the issue carries the
         grid repair's per-grade value set (slot 19), render it as the
         familiar grade grid in the RariQ look — grades alongside
         values, only the cells the repair valued. */
      var grid = '';
      if (it[19] && it[19].length) {
        grid = '<div class="grade-block"><div class="grade-title">Values by grade</div>' +
          it[19].map(function (c) {
            return '<div class="grade-row"><span>' + esc(c[0]) + '</span><b>' + money(c[1]) + '</b></div>';
          }).join('') + '</div>';
      }
      /* Refresh #23 FULL (Brendon, Dec 7, 2026): the Price Guide
         headline is a single trusted value, never a range. Single
         figure (low == high) → that figure leads. A spread with a
         grid → the grid is the price presentation and leads; no
         range banner. A genuine spread with no grid → no numeric
         headline at all; the spread appears only in this detail
         line, never as the headline claim. */
      var head = moneyHeadline(est, it[19]);
      var headHtml = '';
      if (head && !head.grade) headHtml = '<div class="melt-big">' + head.text + '</div>';
      var labelHtml = '<div class="melt-detail"><b>' + esc(est[5] || ESTIMATE_LABEL_SHORT) + '.</b>' +
        (conf ? ' Confidence: ' + esc(conf) + '.' : '') + '</div>';
      var spreadHtml = '';
      if (!head) {
        spreadHtml = '<div class="melt-detail">Estimate range: ' + money(est[0]) + ' – ' + money(est[1]) + '.</div>';
      }
      var basisHtml = est[4] ? '<div class="melt-detail">' + esc(est[4]) + '</div>' : '';
      if (head && head.grade) {
        /* grid leads the price presentation */
        return '<div class="panel"><h2>RariQ Price Guide</h2>' +
          labelHtml + grid + basisHtml +
          (est[3] ? '' : meltFoot) + '</div>';
      }
      return '<div class="panel"><h2>RariQ Price Guide</h2>' +
        headHtml + labelHtml + spreadHtml + basisHtml + grid +
        (est[3] ? '' : meltFoot) + '</div>';
    }
    return '<div class="panel"><h2>RariQ Price Guide</h2>' +
      '<p class="building"><b>No value published for this issue yet.</b> ' +
      'RariQ values are Fair Market Values set by expert judgment from the whole ' +
      'market, or clearly labeled estimates from public listings &amp; guides — never copied from another price ' +
      'guide, and never invented. This issue has neither yet.</p>' +
      meltFoot + '</div>';
  }
  /* Actual sales (tuple 27, Refresh #32): realized-sale lines banked
     in the sales store and joined at print time — price · grade as
     stated (designation/Details as stated) · grading service · date ·
     venue. Evidence display only: these lines never set or change
     the values above. An issue with no recorded sales shows no block. */
  function fmtSaleDate(iso) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return String(iso || '');
    var mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][parseInt(p[1], 10) - 1];
    return (mon || p[1]) + ' ' + parseInt(p[2], 10) + ', ' + p[0];
  }
  function salesPanel(it) {
    var sl = it[27];
    if (!sl || !sl[1] || !sl[1].length) return '';
    var lines = sl[1].map(function (l) {
      return '<div class="sale-line"><b>' + money(l[0]) + '</b><span>' + esc(l[1]) +
        (l[2] ? ' · ' + esc(l[2]) : '') + ' · ' + esc(fmtSaleDate(l[3])) + ' · ' + esc(l[4]) + '</span></div>';
    }).join('');
    var more = sl[0] > sl[1].length ?
      '<div class="melt-detail">' + sl[0].toLocaleString('en-US') + ' sales recorded</div>' : '';
    return '<div class="panel"><h2>Actual sales</h2>' + lines + more + '</div>';
  }
  /* Photo rule: the slot shows THIS issue's own photo from the RariQ
     library (corroborated records only), or an honest empty slot.
     No decorative or generic art ever goes in this slot. */
  function photoSlot(it) {
    var photos = it[15];
    if (photos && photos.length) {
      var figs = photos.map(function (p) {
        return '<figure class="photo-fig"><a href="' + esc(p[1]) + '" target="_blank" rel="noopener">' +
          '<img src="' + esc(p[0]) + '" alt="Photo of this issue" loading="lazy"></a>' +
          '<figcaption>Photo: ' + esc(p[2] || 'RariQ photo library') +
          (p[3] ? ' · ' + esc(p[3]) : '') + (p[4] ? ' · ' + esc(p[4]) : '') +
          (p[5] ? ' · <a href="' + esc(p[5]) + '" target="_blank" rel="noopener">Source</a>' : '') +
          '</figcaption></figure>';
      }).join('');
      return '<div class="panel photo-panel">' + figs + '</div>';
    }
    return '<div class="photo-pending"><div class="pp-title">No photo yet</div>' +
      '<div class="pp-text">RariQ shows each issue’s own photo from its photo library — ' +
      'never a stand-in image. This issue’s photo has not been matched yet.</div></div>';
  }
  /* PMG population facts (tuple 25): graded-population counts keyed
     from the PMG Population Report — facts about how many examples
     PMG has graded, never a value. Shown only where the catalog
     carries them for this issue. */
  function pmgPanel(it) {
    var p = it[25];
    if (!p) return '';
    var gradeRows = '';
    if (p.g) {
      var keys = Object.keys(p.g).sort(function (a, b) {
        var na = parseFloat(a), nb = parseFloat(b);
        return (isNaN(na) ? 999 : na) - (isNaN(nb) ? 999 : nb) || (a < b ? -1 : 1);
      });
      gradeRows = '<div class="grade-block"><div class="grade-title">Graded examples by grade</div>' +
        keys.map(function (g) {
          return '<div class="grade-row"><span>' + esc(g) + '</span><b>' + esc(p.g[g]) + '</b></div>';
        }).join('') + '</div>';
    }
    return '<div class="panel"><h2>PMG Population</h2>' +
      (typeof p.t === 'number' ? '<div class="melt-big">' + p.t.toLocaleString('en-US') + '</div>' +
        '<div class="melt-detail"><b>Total graded by PMG</b> for this issue.</div>' : '') +
      (p.p1 ? '<div class="melt-detail"><b>Population 1</b> — PMG has graded a single example.</div>' : '') +
      gradeRows +
      '<div class="melt-detail">Source: ' + esc(p.src || 'PMG Population Report') +
      (p.asOf ? ' · as of ' + esc(p.asOf) : '') + '. Population counts are facts about graded examples, not a value.</div></div>';
  }
  /* Refresh #22: ItemPage/Product structured data for the issue
     being rendered, built from the tuple. The node is replaced on
     every render (id rq-jsonld) — never duplicated. */
  function injectIssueJsonLd(s, it, title) {
    var old = document.getElementById('rq-jsonld');
    if (old) old.remove();
    var hv = null;
    if (it[16]) hv = it[16][0][0][1];
    else if (it[14]) hv = it[14][0];
    var product = {
      '@type': 'Product',
      name: title,
      category: KIND_LABEL[s.kind] || s.kind,
      countryOfOrigin: s.country
    };
    if (typeof it[1] === 'number' && it[1] > 0) product.productionDate = String(it[1]);
    if (it[4]) product.material = it[4];
    if (typeof hv === 'number') {
      product.offers = { '@type': 'Offer', priceCurrency: 'USD', price: hv };
    }
    var el = document.createElement('script');
    el.type = 'application/ld+json';
    el.id = 'rq-jsonld';
    el.textContent = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'ItemPage',
      name: title,
      mainEntity: product
    });
    document.head.appendChild(el);
  }
  function renderIssue() {
    var host = document.getElementById('issue-view');
    if (!host) return;
    var params = new URLSearchParams(location.search);
    var k = params.get('k'), id = params.get('id');
    loadSeries(k).then(function (s) {
      if (!s) { host.innerHTML = '<p class="noresult">Catalog entry not found.</p>'; return; }
      var it = null;
      // id may be the full identityHash (series links) or its 10-char prefix
      // (search results) — match by prefix within this one series.
      for (var i = 0; i < s.issues.length; i++) if (s.issues[i][12].indexOf(id) === 0) { it = s.issues[i]; break; }
      if (!it) { host.innerHTML = '<p class="noresult">Catalog entry not found.</p>'; return; }
      var title = issueTitle(s, it);
      document.title = title + ' — RariQ Catalog';
      injectIssueJsonLd(s, it, title);
      var spec = [];
      function row(label, val) { if (val !== null && val !== undefined && val !== '') spec.push('<tr><th>' + esc(label) + '</th><td>' + esc(val) + '</td></tr>'); }
      row('Country', s.country);
      row('Type', KIND_LABEL[s.kind] || s.kind);
      row('Denomination', it[17] || it[0]);
      row('Series', s.seriesDisplay || s.series);
      row('Year', it[10] ? null : fmtYear(it[1]));
      row('Date range', it[10] ? fmtRange(it[10]) : null);
      row('Mint mark', it[2]);
      row('Variety', it[18] || it[3]);
      row('Metal', it[4]);
      row('Weight', it[5] ? it[5] + (it[7] ? ' (' + it[7] + ')' : '') : null);
      row('Finish', it[6]);
      row('District', it[9]);
      row('Class', it[26]);
      row('Printer', it[22]);
      row('Engraver', it[23]);
      row('Designer', it[24]);
      catRefsList(it).forEach(function (r) { row(r.sys || 'Catalog number', r.val); });
      var srcName = it[11] ? (SOURCE_NAMES[it[11]] || it[11]) : 'RariQ series records';
      host.innerHTML = crumbFor(s) +
        '<div class="issue-head"><h1>' + esc(it[17] || it[0]) + (it[18] ? ' · ' + esc(it[18]) : '') +
        ' — ' + esc(s.seriesDisplay || s.series) + '</h1>' +
        '<div class="sub">' + esc(s.country) + ' · ' + esc(it[10] ? fmtRange(it[10]) : fmtYear(it[1])) +
        (it[4] ? ' · ' + esc(it[4]) : '') + '</div></div>' +
        (it[20] ? '<div class="fan-banner"><b>Fantasy issue</b> — unofficial piece with ' +
          'no legal-tender status. RariQ catalogues fantasy pieces in their own ' +
          '<a href="' + BASE + 'fantasy/index.html">fantasy section</a>.</div>' : '') +
        photoSlot(it) +
        '<div class="panel"><h2>Specifications</h2><table class="spec">' + spec.join('') + '</table></div>' +
        pmgPanel(it) +
        pricePanel(it) +
        salesPanel(it) +
        '<p class="prov">Catalog data: RariQ · Source: ' + esc(srcName) +
        (it[13] ? ' · Status: ' + esc(it[13]) : '') + '</p>' +
        '<p><a href="' + BASE + 'series.html?k=' + encodeURIComponent(k) + '">← All issues in the ' +
        esc(s.seriesDisplay || s.series) + ' series</a></p>';
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    renderTicker();
    attachSearch();
    renderSeries();
    renderIssue();
  });
})();
