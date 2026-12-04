'use strict';

const state = {
    rows: [],
    label: '',
    fields: [],
    breakdown: 'all',
    breakdownOptions: [],
    hidden: new Set(),
    country: '',
    province: '',
    provinceCentroids: {},   // normalized name -> [lon, lat]
    countryCentroids: {},    // normalized name -> [lon, lat]
    aggreg: null,
};

// Same spirit as agari-frontend constants/mapFilters.ts (typing fields first)
const BREAKDOWN_PRIORITY = [
    'lineage_clade_name', 'lineage_name', 'sequence_type', 'serogroup',
    'serotype', 'biotype', 'K_type', 'O_type', 'fimH_type',
    'drug_resistance_type', 'resistance_phenotype',
    'host_disease', 'purpose_of_sampling',
];
const SERIES_CAP = 10;      // stacked-area top series (rest -> Other)
const MARKER_SEG_CAP = 6;   // donut segments (rest -> grey)

const PALETTE = [
    '#2563eb', '#f59e0b', '#10b981', '#ef4444', '#8b5cf6', '#06b6d4',
    '#ec4899', '#84cc16', '#f97316', '#64748b', '#14b8a6', '#a855f7',
];

// Registered by later stages: { map, charts, table } — each a zero-arg fn.
const renderers = {};

function normName(s) {
    return String(s || '').trim().toLowerCase();
}

function parseTSV(text) {
    const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        .replace(/^\uFEFF/, '').split('\n').filter(l => l.length);
    if (!lines.length) return { headers: [], rows: [] };
    const headers = lines[0].split('\t').map(h => h.trim());
    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        const cells = lines[i].split('\t');
        if (cells.every(c => c === '')) continue;
        const row = {};
        headers.forEach((h, idx) => { if (h) row[h] = (cells[idx] || '').trim(); });
        rows.push(row);
    }
    return { headers, rows };
}

function geomCenter(geom) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    const walk = c => {
        if (typeof c[0] === 'number') {
            if (c[0] < minx) minx = c[0];
            if (c[0] > maxx) maxx = c[0];
            if (c[1] < miny) miny = c[1];
            if (c[1] > maxy) maxy = c[1];
        } else c.forEach(walk);
    };
    walk(geom.coordinates);
    return [(minx + maxx) / 2, (miny + maxy) / 2];
}

function pickName(props) {
    for (const k of ['name', 'NAME', 'admin', 'Admin', 'woe_name', 'name_en']) {
        if (props[k]) return props[k];
    }
    return null;
}

async function loadCentroids() {
    // Province + country centers from the same geojsons the frontend map
    // uses (agari-frontend/website/public/maps, slim-copied into maps/).
    try {
        const [prov, ctry] = await Promise.all([
            fetch('/maps/provinces_filtered.geojson').then(r => r.json()),
            fetch('/maps/countries_africa.geojson').then(r => r.json()),
        ]);
        for (const f of prov.features || []) {
            const name = pickName(f.properties || {});
            if (!name) continue;
            state.provinceCentroids[normName(name)] = geomCenter(f.geometry);
        }
        for (const f of ctry.features || []) {
            const name = pickName(f.properties || {});
            if (!name) continue;
            state.countryCentroids[normName(name)] = geomCenter(f.geometry);
        }
        console.log(`centroids: ${Object.keys(state.provinceCentroids).length} provinces, ` +
            `${Object.keys(state.countryCentroids).length} countries`);
    } catch (e) {
        console.warn('centroid load failed (map falls back to country centers):', e);
    }
}

function valueOf(row, field) {
    return (row[field] || '').trim();
}

function breakdownValueOf(row) {
    if (state.breakdown === 'all') return 'All';
    return valueOf(row, state.breakdown) || 'Not provided';
}

function detectBreakdownOptions(rows) {
    const fields = new Set();
    for (const f of BREAKDOWN_PRIORITY) {
        if (rows.some(r => valueOf(r, f))) fields.add(f);
    }
    // low-cardinality fallback fields (2..25 distinct non-empty values)
    const sample = rows.slice(0, 300);
    for (const f of state.fields) {
        if (fields.has(f) || !/lineage|_type|sero|disease|group|phenotype|purpose|state/i.test(f)) continue;
        const vals = new Set();
        for (const r of sample) {
            const v = valueOf(r, f);
            if (v) vals.add(v);
            if (vals.size > 25) break;
        }
        if (vals.size >= 2 && vals.size <= 25) fields.add(f);
    }
    return [...fields];
}

function monthKeys(n, endKey) {
    const [y, m] = endKey.split('-').map(Number);
    const keys = [];
    for (let i = n - 1; i >= 0; i--) {
        const d = new Date(y, m - 1 - i, 1);
        keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    }
    return keys;
}

function monthKeyOf(iso) {
    return typeof iso === 'string' && /^\d{4}-\d{2}/.test(iso) ? iso.slice(0, 7) : '';
}

function fmtMonthKey(k) {
    const [y, m] = k.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-US',
        { month: 'short', year: '2-digit' });
}

function aggregate() {
    const rows = state.rows;
    const b = state.breakdown;
    const hiddenOk = row => b === 'all' || !state.hidden.has(breakdownValueOf(row));

    const inLoc = row => (!state.country
        || valueOf(row, 'geo_loc_name_country') === state.country)
        && (!state.province
            || valueOf(row, 'geo_loc_name_state_province_territory') === state.province);
    const filtered = rows.filter(r => hiddenOk(r) && inLoc(r));

    // Legend counts cover everything in the location (so a hidden value keeps
    // its chip, struck through, and can be toggled back on).
    const breakdownCounts = new Map();
    for (const r of rows.filter(inLoc)) {
        const bv = breakdownValueOf(r);
        breakdownCounts.set(bv, (breakdownCounts.get(bv) || 0) + 1);
    }

    // 12-month buckets ending at the later of (max date, this month)
    const thisKey = monthKeyOf(new Date().toISOString().slice(0, 10));
    let endKey = thisKey;
    for (const r of rows) {
        const k = monthKeyOf(r.sample_collection_date);
        if (k && k > endKey) endKey = k;
    }
    const keys = monthKeys(12, endKey);
    const monthly = Object.fromEntries(keys.map(k => [k, 0]));
    const stackedRaw = new Map(); // value -> Map(month -> n)
    const geo = new Map();        // 'country||province' -> { total, byValue }
    for (const r of filtered) {
        const mk = monthKeyOf(r.sample_collection_date);
        if (mk in monthly) monthly[mk] += 1;
        const bv = breakdownValueOf(r);
        const sv = b === 'all' ? 'All' : bv;
        if (!stackedRaw.has(sv)) stackedRaw.set(sv, new Map());
        const sm = stackedRaw.get(sv);
        if (mk) sm.set(mk, (sm.get(mk) || 0) + 1);
        const key = `${valueOf(r, 'geo_loc_name_country')}||${valueOf(r, 'geo_loc_name_state_province_territory')}`;
        if (!geo.has(key)) geo.set(key, { total: 0, byValue: new Map() });
        const g = geo.get(key);
        g.total += 1;
        g.byValue.set(bv, (g.byValue.get(bv) || 0) + 1);
    }

    // stacked series: top SERIES_CAP values by count, rest merged
    const sortedVals = [...breakdownCounts.entries()].sort((a, z) => z[1] - a[1]);
    const topVals = sortedVals.slice(0, SERIES_CAP).map(e => e[0]);
    const series = topVals.map(name => ({
        name,
        data: keys.map(k => (stackedRaw.get(name) || new Map()).get(k) || 0),
    }));
    if (sortedVals.length > SERIES_CAP) {
        const rest = sortedVals.slice(SERIES_CAP).map(e => e[0]);
        const data = keys.map(k => rest.reduce(
            (acc, v) => acc + ((stackedRaw.get(v) || new Map()).get(k) || 0), 0));
        if (data.some(d => d > 0)) series.push({ name: 'Other', data });
    }

    // location options: countries ignore location filter, provinces cascade
    const countries = new Map();
    const provinces = new Map();
    for (const r of rows.filter(hiddenOk)) {
        const c = valueOf(r, 'geo_loc_name_country');
        const p = valueOf(r, 'geo_loc_name_state_province_territory');
        if (c) countries.set(c, (countries.get(c) || 0) + 1);
        if (p && (!state.country || c === state.country)) {
            provinces.set(p, (provinces.get(p) || 0) + 1);
        }
    }

    state.aggreg = {
        filteredCount: filtered.length,
        total: rows.length,
        keys, monthly,
        breakdownCounts,
        series,
        geo,
        countries, provinces,
        filtered,
    };
    return state.aggreg;
}

function centroidFor(country, province) {
    const p = state.provinceCentroids[normName(province)];
    if (p) return p;
    const c = state.countryCentroids[normName(country)];
    if (c) return c;
    return null;
}

function colorFor(name) {
    if (state.breakdown === 'all') return PALETTE[0];
    // same count-desc order as renderShell's chips and the stacked series,
    // so legend, donuts and chart always agree on a value's colour
    const entries = [...state.aggreg.breakdownCounts.entries()]
        .sort((x, z) => z[1] - x[1]);
    const idx = entries.findIndex(e => e[0] === name);
    return PALETTE[(idx < 0 ? 0 : idx) % PALETTE.length];
}

function renderShell() {
    const a = state.aggreg;
    document.getElementById('datasetLabel').textContent = state.rows.length
        ? `${state.label} · ${a.total} rows` : 'no dataset loaded';

    // breakdown select (options sticky per dataset)
    const sel = document.getElementById('breakdownSelect');
    const wanted = ['all', ...state.breakdownOptions];
    if (sel.options.length !== wanted.length
        || [...sel.options].some((o, i) => o.value !== wanted[i])) {
        sel.innerHTML = wanted.map(v =>
            `<option value="${v}">${v === 'all' ? 'Show all' : v}</option>`).join('');
        sel.value = state.breakdown;
    }

    // stats card
    document.getElementById('statsLabel').textContent = state.breakdown === 'all'
        ? 'Isolates' : `Isolates · ${state.breakdown}`;
    document.getElementById('statsCount').textContent = a.filteredCount.toLocaleString();
    document.getElementById('statsStart').textContent = fmtMonthKey(a.keys[0]);
    document.getElementById('statsEnd').textContent = fmtMonthKey(a.keys[a.keys.length - 1]);

    // legend chips (toggle = hidden values)
    const legendTitle = document.getElementById('legendTitle');
    const legend = document.getElementById('legend');
    legendTitle.textContent = state.breakdown === 'all' ? 'Values'
        : `By ${state.breakdown}`;
    if (state.breakdown === 'all') {
        legend.innerHTML = '<span class="empty">single series — pick a field above for donuts</span>';
    } else {
        const entries = [...a.breakdownCounts.entries()].sort((x, z) => z[1] - x[1]);
        legend.innerHTML = entries.map(([v, n]) =>
            `<span class="chip${state.hidden.has(v) ? ' off' : ''}" data-v="${v.replace(/"/g, '"')}">` +
            `<span class="dot" style="background:${colorFor(v)}"></span>${v} (${n})</span>`).join('')
            || '<span class="empty">no values</span>';
    }

    // location selects with counts
    const lc = document.getElementById('locCountry');
    const lp = document.getElementById('locProvince');
    lc.innerHTML = '<option value="">All countries</option>'
        + [...a.countries.entries()].sort((x, z) => z[1] - x[1])
            .map(([n, c]) => `<option value="${n}"${n === state.country ? ' selected' : ''}>${n} (${c})</option>`).join('');
    lp.innerHTML = '<option value="">All provinces</option>'
        + [...a.provinces.entries()].sort((x, z) => z[1] - x[1])
            .map(([n, c]) => `<option value="${n}"${n === state.province ? ' selected' : ''}>${n} (${c})</option>`).join('');
    lp.disabled = !state.country && a.provinces.size === 0;
}

function renderAll() {
    if (!state.rows.length) return;
    aggregate();
    renderShell();
    for (const [name, fn] of Object.entries(renderers)) {
        try { fn(); } catch (e) { console.warn(`renderer ${name} failed:`, e); }
    }
}

async function loadDataset(rows, label) {
    if (!rows.length) {
        const banner = document.getElementById('banner');
        if (banner) {
            banner.style.display = '';
            banner.textContent = 'No rows found in that file.';
        }
        return;
    }
    state.rows = rows;
    state.label = label;
    state.fields = [...new Set(rows.flatMap(r => Object.keys(r)))];
    state.breakdownOptions = detectBreakdownOptions(rows);
    if (state.breakdown !== 'all' && !state.breakdownOptions.includes(state.breakdown)) {
        state.breakdown = 'all';
    }
    state.hidden = new Set();
    state.country = '';
    state.province = '';
    renderAll();
    console.log('dataset:', rows.length, 'rows ·',
        state.breakdownOptions.length, 'breakdown fields ·',
        `centroids ${Object.keys(state.provinceCentroids).length}p /`,
        `${Object.keys(state.countryCentroids).length}c`);
}
window.loadDataset = loadDataset;

// --- sidebar charts (stage S5): 12-month bars + stacked area ---------------
function renderCharts() {
    const a = state.aggreg;

    // stats card: 12-month bars (PathogenStatsCard-style)
    const bars = document.getElementById('statsBars');
    if (bars) {
        const vals = a.keys.map(k => a.monthly[k] || 0);
        const max = Math.max(1, ...vals);
        bars.innerHTML = vals.map((v, i) =>
            `<div class="bar" style="height:${Math.max(3, Math.round((v / max) * 100))}%" ` +
            `title="${fmtMonthKey(a.keys[i])}: ${v}"></div>`).join('');
    }

    // stacked area: month × series polygons (plain SVG, no chart lib)
    const host = document.getElementById('stackedArea');
    if (host) {
        const W = 312, H = 140, PADL = 4, PADR = 4, PADT = 6, PADB = 14;
        const n = a.keys.length;
        const totals = a.keys.map((_, i) =>
            a.series.reduce((s, se) => s + se.data[i], 0));
        const max = Math.max(1, ...totals);
        const x = i => PADL + (i / Math.max(1, n - 1)) * (W - PADL - PADR);
        const y = v => H - PADB - (v / max) * (H - PADT - PADB);
        const cum = new Array(n).fill(0);
        const paths = a.series.map((se, si) => {
            const lower = [...cum];
            se.data.forEach((v, i) => { cum[i] += v; });
            let d = '';
            for (let i = 0; i < n; i++) {
                d += (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(cum[i]).toFixed(1);
            }
            for (let i = n - 1; i >= 0; i--) {
                d += 'L' + x(i).toFixed(1) + ' ' + y(lower[i]).toFixed(1);
            }
            return `<path d="${d}Z" fill="${PALETTE[si % PALETTE.length]}" fill-opacity="0.85"/>`;
        }).join('');
        const grid = `<line x1="${PADL}" y1="${H - PADB}" x2="${W - PADR}" y2="${H - PADB}" stroke="#e2e8f0"/>`;
        host.innerHTML =
            `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" ` +
            `role="img" aria-label="cases over time">${grid}${paths}</svg>` +
            `<div class="bar-labels"><span>${fmtMonthKey(a.keys[0])}</span>` +
            `<span>${fmtMonthKey(a.keys[n - 1])}</span></div>`;
    }

    // stacked legend (informational, mirrors frontend series colours)
    const sLegend = document.getElementById('stackedLegend');
    if (sLegend) {
        sLegend.innerHTML = a.series.map((se, si) =>
            `<span class="chip" style="cursor:default" title="${se.data.reduce((x, y) => x + y, 0)} cases">` +
            `<span class="dot" style="background:${PALETTE[si % PALETTE.length]}"></span>${se.name}</span>`).join('');
    }
}
renderers.charts = renderCharts;

// --- table view (stage S6): raw TSV rows, filterable ------------------------
function renderTable() {
    const wrap = document.getElementById('tableWrap');
    if (!wrap) return;
    const a = state.aggreg;
    // numeric entities built at runtime: '&#' + code + ';' avoids literal
    // entity text in source while still HTML-escaping table cells
    const esc = s => String(s).replace(/[&<>]/g, c => '&#' + c.charCodeAt(0) + ';');
    const q = (document.getElementById('tableFilter') ?
        document.getElementById('tableFilter').value : '').trim().toLowerCase();
    let rows = a.filtered;
    if (q) rows = rows.filter(r => state.fields.some(f => (r[f] || '').toLowerCase().includes(q)));
    const cap = 2000;
    const shown = rows.slice(0, cap);
    const countEl = document.getElementById('tableCount');
    if (countEl) countEl.textContent = rows.length === a.total
        ? `${rows.length} rows`
        : `${rows.length} of ${a.total} rows` + (rows.length > cap ? ` (showing first ${cap})` : '');
    if (!shown.length) {
        wrap.innerHTML = '<p class="empty" style="padding:16px">No rows match.</p>';
        return;
    }
    const head = state.fields.map(f => `<th>${esc(f)}</th>`).join('');
    const body = shown.map(r =>
        '<tr>' + state.fields.map(f => `<td>${esc(r[f] || '')}</td>`).join('') + '</tr>').join('');
    wrap.innerHTML = `<table class="tsv-table"><thead><tr>${head}</tr></thead>` +
        `<tbody>${body}</tbody></table>`;
}
renderers.table = renderTable;

function activateTab(name) {
    const dash = document.getElementById('tabDash');
    const tbl = document.getElementById('tabTable');
    if (!dash || !tbl) return;
    document.querySelectorAll('.ptab').forEach(btn =>
        btn.classList.toggle('active', btn.dataset.tab === name));
    dash.classList.toggle('hidden', name !== 'dash');
    tbl.classList.toggle('hidden', name !== 'table');
    if (name === 'dash' && map) map.resize(); // overlay show/hide doesn't resize, but be safe
    if (name === 'table') {
        renderTable();
        tbl.scrollIntoView({ block: 'nearest' });
    }
}

// --- map (stage S4): maplibre + local geojson basemap + donut markers -----
let map = null;
let mapMarkers = [];

const FRONT_COLORS = {
    background: '#aadaff', land: '#f5f5f5', boundary0: '#b8b8b8',
    boundary1: '#cccccc', text: '#5f6368', halo: '#ffffff',
};

function ensureMap() {
    if (map || typeof maplibregl === 'undefined') return map;
    map = new maplibregl.Map({
        container: 'map',
        style: {
            version: 8,
            glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
            sources: {
                countries: { type: 'geojson', data: '/maps/countries_africa.geojson' },
                countriesRest: { type: 'geojson', data: '/maps/rest_of_world.geojson' },
                provinces: { type: 'geojson', data: '/maps/provinces_filtered.geojson' },
                countriesLabels: { type: 'geojson', data: '/maps/countries_labels.geojson' },
                provincesLabels: { type: 'geojson', data: '/maps/provinces_labels.geojson' },
            },
            layers: [
                { id: 'background', type: 'background',
                  paint: { 'background-color': FRONT_COLORS.background } },
                { id: 'admin-0-fill', type: 'fill', source: 'countriesRest',
                  paint: { 'fill-color': '#eef2f7' } },
                { id: 'admin-0-fill-af', type: 'fill', source: 'countries',
                  paint: { 'fill-color': FRONT_COLORS.land } },
                { id: 'admin-0-boundary', type: 'line', source: 'countries',
                  layout: { 'line-join': 'round', 'line-cap': 'round' },
                  paint: { 'line-color': FRONT_COLORS.boundary0, 'line-width': 1 } },
                { id: 'admin-1-boundary', type: 'line', source: 'provinces', minzoom: 3,
                  layout: { 'line-join': 'round', 'line-cap': 'round' },
                  paint: {
                    'line-color': FRONT_COLORS.boundary1, 'line-width': 0.8,
                    'line-opacity': ['interpolate', ['linear'], ['zoom'], 3, 0, 4, 0.2, 5, 0.6, 6, 1],
                    'line-dasharray': [2, 2],
                  } },
                { id: 'country-label', type: 'symbol', source: 'countriesLabels', minzoom: 3,
                  layout: {
                    'text-field': '{label_name}', 'text-font': ['Noto Sans Regular'],
                    'text-size': 12, 'text-transform': 'uppercase',
                    'text-letter-spacing': 0.1, 'text-allow-overlap': true,
                  },
                  paint: {
                    'text-color': FRONT_COLORS.text, 'text-halo-color': FRONT_COLORS.halo,
                    'text-halo-width': 1,
                    'text-opacity': ['interpolate', ['linear'], ['zoom'], 2, 0, 3, 1],
                  } },
                { id: 'province-label', type: 'symbol', source: 'provincesLabels', minzoom: 4.5,
                  layout: { 'text-field': '{name}', 'text-font': ['Noto Sans Regular'],
                            'text-size': 10 },
                  paint: { 'text-color': FRONT_COLORS.text,
                           'text-halo-color': FRONT_COLORS.halo, 'text-halo-width': 1 } },
            ],
        },
        bounds: [[-18, -36], [52, 38]],
        maxZoom: 6, minZoom: 2,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    return map;
}

function donutHTML(g, maxCount) {
    const size = Math.round(20 + Math.sqrt(g.total / maxCount) * 34);
    const entries = [...g.byValue.entries()].sort((a, z) => z[1] - a[1]);
    const top = entries.slice(0, MARKER_SEG_CAP);
    const restCount = entries.slice(MARKER_SEG_CAP).reduce((s, e) => s + e[1], 0);
    const segs = restCount > 0 ? [...top, ['Other', restCount]] : top;
    const total = segs.reduce((s, e) => s + e[1], 0) || 1;
    let acc = 0;
    const stops = segs.map(([v, n]) => {
        const from = (acc / total) * 100;
        acc += n;
        const to = (acc / total) * 100;
        return `${v === 'Other' ? '#94a3b8' : colorFor(v)} ${from.toFixed(1)}% ${to.toFixed(1)}%`;
    }).join(', ');
    const hole = Math.round(size * 0.30);
    const bg = `radial-gradient(circle, rgba(255,255,255,.96) 0 ${hole / (size / 2) * 100}%, transparent ${hole / (size / 2) * 100 + 1}%), conic-gradient(${stops})`;
    const detail = segs.map(([v, n]) => `${v}: ${n}`).join(', ');
    return `<div class="donut-wrap" title="${detail}">` +
        `<div class="donut-tip">${detail}</div>` +
        `<div class="donut" data-count="${size >= 30 ? g.total : ''}" ` +
        `style="width:${size}px;height:${size}px;background:${bg}"></div></div>`;
}

function clearMarkers() {
    for (const m of mapMarkers) m.remove();
    mapMarkers = [];
}

function renderMap() {
    const m = ensureMap();
    if (!m) return;
    clearMarkers();
    const a = state.aggreg;
    const groups = [...a.geo.entries()].map(([key, g]) => {
        const [country, province] = key.split('||');
        return { country, province, g, center: centroidFor(country, province) };
    }).filter(x => x.center);
    if (!groups.length) return;
    const maxCount = Math.max(...groups.map(x => x.g.total));
    for (const x of groups) {
        const el = document.createElement('div');
        el.innerHTML = donutHTML(x.g, maxCount);
        const marker = new maplibregl.Marker({ element: el.firstChild, anchor: 'center' })
            .setLngLat(x.center).addTo(m);
        mapMarkers.push(marker);
    }
    // fit bounds when a location filter narrows the view
    if (state.country || state.province) {
        const bounds = new maplibregl.LngLatBounds();
        for (const x of groups) bounds.extend(x.center);
        if (!bounds.isEmpty()) {
            m.fitBounds(bounds, { padding: 90, maxZoom: 6, duration: 500 });
        }
    }
}
renderers.map = renderMap;

// --- interactions ----------------------------------------------------------
function initPreview() {
    const bSel = document.getElementById('breakdownSelect');
    if (bSel) bSel.addEventListener('change', e => {
        state.breakdown = e.target.value;
        state.hidden = new Set();
        renderAll();
    });

    const legend = document.getElementById('legend');
    if (legend) legend.addEventListener('click', e => {
        const chip = e.target.closest('.chip');
        if (!chip || state.breakdown === 'all') return;
        const v = chip.dataset.v;
        if (state.hidden.has(v)) state.hidden.delete(v);
        else state.hidden.add(v);
        renderAll();
    });

    const lc = document.getElementById('locCountry');
    if (lc) lc.addEventListener('change', e => {
        state.country = e.target.value;
        state.province = '';
        renderAll();
    });
    const lp = document.getElementById('locProvince');
    if (lp) lp.addEventListener('change', e => {
        state.province = e.target.value;
        renderAll();
    });

    const upload = document.getElementById('tsvUpload');
    if (upload) upload.addEventListener('change', async e => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const { headers, rows } = parseTSV(await file.text());
        state.fields = headers;
        await loadDataset(rows, file.name);
    });

    loadCentroids();
    ensureMap(); // map is always visible in the new layout — init on load

    // preview panel tabs + row filter (stage S6)
    document.querySelectorAll('.ptab').forEach(btn =>
        btn.addEventListener('click', () => activateTab(btn.dataset.tab)));
    const tableFilter = document.getElementById('tableFilter');
    if (tableFilter) tableFilter.addEventListener('input', renderTable);
}

// Called by the builder after a successful generation: one thing, previewed
// immediately (no upload needed). Rows are the in-memory generator rows.
window.showPreviewPanel = async function (rows, label) {
    const panel = document.getElementById('previewPanel');
    if (!panel) return;
    await loadDataset(rows, label);
    panel.classList.remove('hidden');
    activateTab('dash');
    if (map) map.resize();
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
};

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPreview);
} else {
    initPreview();
}
