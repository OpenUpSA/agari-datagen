const { uniqueNamesGenerator, adjectives, colors, animals } = window.uniqueNamesGenerator;

// Global variable to store country-to-provinces mapping
let countryToProvincesMap = null;
// Shared realism rules (realism.json / cities.json) — the same files the CLI
// (generate_dummy_tsv.py) and lint_tsv.py use, so browser and CLI output stay
// coherent. Loaded once at startup by loadRealismRules().
let realismRules = null;
let cityMap = null;

function generateUniqueName() {
    return uniqueNamesGenerator({ dictionaries: [adjectives, colors, animals], separator: '', style: 'capital' });
}

async function loadCountryProvincesMapping() {
    try {
        const response = await fetch('/africa_hierarchical_enriched.json');
        const data = await response.json();
        
        const mapping = {};
        
        // Traverse the hierarchical structure to build country -> provinces mapping
        function traverseHierarchy(node) {
            if (node.type === 'country' && node.children) {
                const countryName = node.name;
                mapping[countryName] = [];
                
                // Collect all provinces/states under this country
                for (const child of node.children) {
                    if (child.type === 'province' || child.type === 'state' || child.type === 'region') {
                        mapping[countryName].push(child.name);
                    }
                }
            }
            
            // Recursively traverse children
            if (node.children) {
                for (const child of node.children) {
                    traverseHierarchy(child);
                }
            }
        }
        
        traverseHierarchy(data);
        console.log('Loaded country-to-provinces mapping:', Object.keys(mapping).length, 'countries');
        return mapping;
    } catch (error) {
        console.error('Failed to load country-provinces mapping:', error);
        return {};
    }
}

function generateRandomNumber(min = 1, max = 100) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function generateRandomDate() {
    const daysBack = Math.floor(Math.random() * 365);
    const date = new Date();
    date.setDate(date.getDate() - daysBack);
    return date.toISOString().split('T')[0];
}

function generateInvalidDate() {
    const invalid = ['2023-13-01', '2023-02-30', '2023-00-15', 'not-a-date', '99/99/9999', ''];
    return invalid[Math.floor(Math.random() * invalid.length)];
}

function generateDNASequence(length) {
    const bases = ['A', 'C', 'G', 'T'];
    let sequence = '';
    for (let i = 0; i < length; i++) {
        sequence += bases[Math.floor(Math.random() * bases.length)];
    }
    return sequence;
}

function randomDateBetween(a, b) {
    const span = Math.round((b - a) / 86400000);
    return fmtISODate(addDays(a, span > 0 ? randInt(0, span) : 0));
}

function applyConstraint(constraint, propDetails) {
    if (constraint.type === 'equals') {
        // If constraint.value is an array, randomly select one value
        if (Array.isArray(constraint.value)) {
            return constraint.value[Math.floor(Math.random() * constraint.value.length)];
        }
        return constraint.value;
    }
    if (constraint.type === 'lessThan') {
        const max = Math.min(constraint.value - 1, propDetails.maximum || constraint.value - 1);
        const min = propDetails.minimum || 1;
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }
    if (constraint.type === 'greaterThan') {
        const min = Math.max(constraint.value + 1, propDetails.minimum || constraint.value + 1);
        const max = propDetails.maximum || constraint.value + 100;
        return Math.floor(Math.random() * (max - min + 1)) + min;
    }
    if (constraint.type === 'between') {
        const lo = Math.min(constraint.from, constraint.to);
        const hi = Math.max(constraint.from, constraint.to);
        if (typeof constraint.from === 'number' && typeof constraint.to === 'number') {
            const solid = (propDetails.oneOf || []).find(
                b => !(b.type === 'string' && b.maxLength === 0)) || propDetails;
            if (solid.type === 'integer') return randInt(Math.ceil(lo), Math.floor(hi));
            return Math.round((lo + Math.random() * (hi - lo)) * 100) / 100;
        }
        const a = parseISODate(String(lo));
        const b = parseISODate(String(hi));
        if (a && b) return randomDateBetween(a, b);
        return null;
    }
    if (constraint.type === 'onOrBefore' || constraint.type === 'onOrAfter') {
        // fill-time fallback for date fields the planner does not own
        const x = parseISODate(String(constraint.value));
        if (!x) return null;
        const todayD = parseISODate(todayStr());
        if (constraint.type === 'onOrBefore') {
            const windowStart = addDays(todayD, -365);
            return x < windowStart ? null : randomDateBetween(windowStart, x);
        }
        return x > todayD ? null : randomDateBetween(x, todayD);
    }
    return null;
}

// ---------------------------------------------------------------------------
// Realism rules — realism.json / cities.json, shared with generate_dummy_tsv.py
// and lint_tsv.py (the linter re-checks every rule below).
// ---------------------------------------------------------------------------

const SENTINELS = new Set(['missing', 'not collected', 'not provided', 'not applicable', 'restricted access']);

function normText(value) {
    return String(value)
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function isSentinel(value) {
    return typeof value === 'string' && SENTINELS.has(normText(value));
}

function schemaEnum(prop) {
    if (!prop || typeof prop !== 'object') return null;
    if (prop.enum) return [...prop.enum];
    for (const branch of [...(prop.oneOf || []), ...(prop.anyOf || [])]) {
        if (branch && typeof branch === 'object' && branch.enum) return [...branch.enum];
    }
    return null;
}

function lenientProvinceMatch(province, candidates) {
    // Exact membership, or the enum value extending a hierarchy name
    // ('Adrar DZA' -> 'Adrar'). One direction only — the reverse made
    // 'Kita' (Mali) match Uganda's 'Kitgum'.
    if (candidates.includes(province)) return true;
    const p = normText(province);
    return candidates.some(c => p.startsWith(normText(c)));
}

function isDateProp(field, prop) {
    if (!prop || typeof prop !== 'object') return false;
    return field.endsWith('_date') || prop.format === 'date' ||
        String(prop.pattern || '').startsWith('\\d{4}');
}

function blankAllowed(prop) {
    if (!prop || typeof prop !== 'object') return false;
    for (const branch of (prop.oneOf || [])) {
        if (branch.type === 'string' && branch.maxLength === 0) return true;
        if (branch.type === 'null') return true;
        if ((branch.enum || []).includes('')) return true;
    }
    if (prop.type === 'string' && prop.maxLength === 0) return true;
    return false;
}

function randInt(lo, hi) {
    return lo + Math.floor(Math.random() * (hi - lo + 1));
}

function choice(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
}

function weightedChoice(items) {
    const weights = items.map(i => Math.max(Number(i.weight ?? 1) || 1, 0.01));
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < items.length; i++) {
        r -= weights[i];
        if (r <= 0) return items[i];
    }
    return items[items.length - 1];
}

function weightedPick(keys, weights) {
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < keys.length; i++) {
        r -= weights[i];
        if (r <= 0) return keys[i];
    }
    return keys[keys.length - 1];
}

function humanLabel(field) {
    const s = field.replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
}

function expandPattern(pattern, field, ctx) {
    // tokens: {stem} {n}{nn}{nnn}... (any run of n -> that many random digits)
    //         {isolate_id} {label} {country}
    return pattern.replace(/\{(\w+)\}/g, (m, token) => {
        if (token === 'stem') return ctx.stem || 'data';
        if (token === 'label') return ctx.label || humanLabel(field);
        if (token === 'isolate_id') return ctx.isolate_id || '';
        if (token === 'country') return ctx.country || '';
        const width = /^n+$/.test(token) ? token.length : undefined;
        if (width !== undefined) {
            return String(Math.floor(Math.random() * Math.pow(10, width))).padStart(width, '0');
        }
        return m;
    });
}

function pickText(field, ctx) {
    // Free-text value from realism.textPatterns — never random noise.
    const patterns = (realismRules && realismRules.textPatterns) || {};
    let template = (patterns.byField || {})[field];
    if (template) {
        if (template === '@city') {
            if (ctx.city) return ctx.city;
            template = patterns.default || '{label} {nnn}';
        }
        return expandPattern(template, field, ctx);
    }
    for (const rule of (patterns.bySuffix || [])) {
        if (field.endsWith(rule.suffix)) return expandPattern(rule.pattern, field, ctx);
    }
    return expandPattern(patterns.default || '{label} {nnn}', field, ctx);
}

function pickEnum(prop, prefer = null, otherShare = 0, otherValue = 'Other') {
    // Schema-valid enum value: optional 'Other' roll, preferred values,
    // then a non-sentinel value 90% of the time.
    const enumVals = schemaEnum(prop);
    if (!enumVals || enumVals.length === 0) return null;
    if (otherShare && enumVals.includes(otherValue) && Math.random() < otherShare) return otherValue;
    if (prefer) {
        const matches = prefer.filter(v => enumVals.includes(v));
        if (matches.length > 0) return choice(matches);
    }
    const real = enumVals.filter(v => !isSentinel(v));
    const sentinels = enumVals.filter(v => isSentinel(v));
    if (real.length > 0 && (sentinels.length === 0 || Math.random() < 0.9)) return choice(real);
    if (sentinels.length > 0) return choice(sentinels);
    return choice(enumVals);
}

function pickCollector(prop, country) {
    // Collector naming the row's country when the enum is country-tagged
    // (same contract as agari-platform seed_uat_data._enum_pick).
    const enumVals = schemaEnum(prop);
    if (!enumVals || enumVals.length === 0) return null;
    if (country) {
        const tagged = enumVals.filter(v => normText(v).includes(normText(country)));
        if (tagged.length > 0) return choice(tagged);
    }
    const untagged = enumVals.filter(v => !v.includes('('));
    if (untagged.length > 0) return choice(untagged);
    return choice(enumVals);
}

// --- date helpers (local-time, matching Python's datetime.date) ------------

function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseISODate(s) {
    if (typeof s !== 'string') return null;
    const m = s.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return isNaN(d.getTime()) ? null : d;
}

function fmtISODate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function addDays(d, n) {
    const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    r.setDate(r.getDate() + n);
    return r;
}

function triangular(min, mode, max) {
    // Inverse-CDF of Python's random.triangular(min, mode, max)
    const u = Math.random();
    const total = max - min;
    const left = (mode - min) / total;
    if (u < left) return min + Math.sqrt(u * total * (mode - min));
    return max - Math.sqrt((1 - u) * total * (max - mode));
}

function generateDummyValue(field, propDetails, plan = {}, constraint = null, forceNonblank = false) {
    if (constraint) {
        const constrainedValue = applyConstraint(constraint, propDetails);
        if (constrainedValue !== null) return constrainedValue;
    }
    const realism = realismRules || {};
    const ctx = plan.ctx || {};
    const prefers = plan.prefers || {};
    const pairParents = plan.pairParents || new Set();
    const otherValue = realism.fieldPairOtherValue || 'Other';

    // oneOf: blank branch ~10% (never for required fields), else first solid
    // branch mostly — mirrors generate_dummy_tsv.py
    if (propDetails && propDetails.oneOf) {
        const branches = propDetails.oneOf;
        const blankBranches = branches.filter(b =>
            (b.type === 'string' && b.maxLength === 0) || b.type === 'null' ||
            (b.enum || []).includes(''));
        const solid = branches.filter(b => !blankBranches.includes(b));
        const useSolid = solid.length > 0 ? solid : branches;
        if (blankBranches.length > 0 && !forceNonblank && Math.random() < 0.1) return '';
        const branch = (forceNonblank || Math.random() < 0.85)
            ? useSolid[0]
            : choice(useSolid);
        return generateDummyValue(field, branch, plan, null, forceNonblank);
    }

    const propType = (propDetails && propDetails.type) || 'string';

    if (propDetails && propDetails.enum) {
        const otherShare = pairParents.has(field) ? 0.08 : 0;
        return pickEnum(propDetails, prefers[field] || null, otherShare, otherValue);
    }
    if (propType === 'array') {
        const items = propDetails.items || {};
        if (items.enum) {
            // Some schemas list a value twice; the platform rejects a list
            // that repeats one, so pick from the distinct values.
            const options = [...new Set(items.enum)];
            const shuffled = options.sort(() => 0.5 - Math.random());
            return shuffled.slice(0, randInt(1, Math.min(3, options.length)));
        }
        const count = randInt(1, 3);
        return Array.from({ length: count }, () => pickText(field, ctx));
    }
    if (propType === 'string') {
        if (isDateProp(field, propDetails)) return plan.collection || generateRandomDate();
        return pickText(field, ctx);
    }
    if (propType === 'number' || propType === 'integer') {
        const max = propDetails.maximum ?? 100;
        const min = propDetails.minimum ?? 1;
        if (propType === 'number') {
            // square-root skew: epidemiological numbers sit near the low end
            return Math.round((min + (max - min) * Math.pow(Math.random(), 2)) * 100) / 100;
        }
        return randInt(min, max);
    }
    return pickText(field, ctx);
}

function injectError(value, propDetails, errorTypes) {
    if (!errorTypes || errorTypes.length === 0) return value;
    const errorType = errorTypes[Math.floor(Math.random() * errorTypes.length)];
    const propType = propDetails.type || 'string';
    switch (errorType) {
        case 'missing': return '';
        case 'invalidDate':
            if (propType === 'string' && propDetails.format === 'date') return generateInvalidDate();
            break;
        case 'outOfRange':
            if (propType === 'number' || propType === 'integer') {
                if (propDetails.maximum) return propDetails.maximum + Math.floor(Math.random() * 100) + 1;
                if (propDetails.minimum) return propDetails.minimum - Math.floor(Math.random() * 100) - 1;
            }
            break;
        case 'invalidEnum':
            if (propDetails.enum) return 'INVALID_' + generateUniqueName();
            break;
        case 'wrongType':
            if (propType === 'number' || propType === 'integer') return 'not_a_number';
            if (propType === 'string') return 12345;
            break;
    }
    return value;
}

async function processFastaFile(filename) {
    const response = await fetch(`/api/fasta/${filename}`);
    const text = await response.text();
    const lines = text.split('\n');
    const headers = [];
    for (const line of lines) {
        if (line.startsWith('>')) {
            const header = line.substring(1).trim();
            if (header) headers.push(header);
        }
    }
    return { filename, headers };
}

// ---------------------------------------------------------------------------
// Row planner — clusters, geography, dates, host profiles (realism.json)
// ---------------------------------------------------------------------------

function deriveDates(collection, props, dateCfg) {
    // All date fields for one row, anchored on the collection date.
    const out = {};
    const today = todayStr();
    const anchorField = dateCfg.anchor || 'sample_collection_date';
    const anchorDate = parseISODate(collection);
    if (anchorField in props) out[anchorField] = collection;
    for (const [field, [lo, hi]] of Object.entries(dateCfg.before || {})) {
        if (field in props) out[field] = fmtISODate(addDays(anchorDate, -randInt(lo, hi)));
    }
    for (const [field, [lo, hi]] of Object.entries(dateCfg.after || {})) {
        if (field in props) {
            let day = addDays(anchorDate, randInt(lo, hi));
            if (fmtISODate(day) > today) day = parseISODate(today); // nothing in the future
            out[field] = fmtISODate(day);
        }
    }
    for (const [field, prop] of Object.entries(props)) {
        if (!(field in out) && isDateProp(field, prop)) out[field] = collection;
    }
    return out;
}

function planRows(numRows, schema, stem, hierarchyMap, constraints = {}) {
    // Assign every row a plan: cluster membership, geography, dates, host
    // profile, shared ids and enum preferences — a direct port of
    // generate_dummy_tsv.py::plan_rows (same realism.json rules).
    // `constraints` (optional) feeds the planner for coherence-critical
    // fields; everything else is applied at fill time.
    const props = (schema && schema.properties) || {};
    const required = (schema && schema.required) || [];
    const realism = realismRules || {};
    const cities = cityMap || {};
    const ccfg = realism.cluster || {};
    const dateCfg = realism.dateRules || {};
    const geoCfg = realism.geo || {};
    const travelCfg = realism.travelRules || {};
    const healthCfg = realism.health || {};
    const vaccCfg = realism.vaccination || {};
    const pairs = realism.fieldPairs || {};
    const pairParents = new Set(Object.values(pairs));
    const pathCfg = ((realism.pathogens || {})[stem]) || {};
    const patterns = realism.textPatterns || {};
    const today = todayStr();
    const todayD = parseISODate(today);

    // ---- constraint-aware planning: date ranges -------------------------
    // Date constraints translate into an allowed range for the collection
    // anchor: every other date derives from it, so the chain stays coherent
    // (lint-clean) instead of being patched after the fact. A date field is
    // F = anchor + s with s in [sLo, sHi] (before-rules shift back,
    // after-rules forward), which inverts to an anchor range per operator.
    const absorbed = new Set();
    const anchorField = dateCfg.anchor || 'sample_collection_date';
    const windowLo = addDays(todayD, -365);
    const windowHi = todayD;
    let anchorLo = windowLo;
    let anchorHi = windowHi;
    let dateConstrained = false;
    const forcedDates = {}; // derived date fields pinned with '='

    function sRange(field) {
        if ((dateCfg.before || {})[field]) {
            const [dlo, dhi] = dateCfg.before[field];
            return [-dhi, -dlo];
        }
        if ((dateCfg.after || {})[field]) {
            const [dlo, dhi] = dateCfg.after[field];
            return [dlo, dhi];
        }
        return [0, 0]; // the anchor itself (or a field that defaults to it)
    }
    const tightenLo = d => { if (d > anchorLo) anchorLo = d; };
    const tightenHi = d => { if (d < anchorHi) anchorHi = d; };
    const dayOf = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
        ? parseISODate(v) : null);

    for (const [field, con0] of Object.entries(constraints)) {
        if (!(field in props) || !isDateProp(field, props[field])) continue;
        absorbed.add(field);
        const con = Array.isArray(con0.value)
            ? { type: 'equals', value: choice(con0.value) } : con0;
        const [sLo, sHi] = sRange(field);
        if (con.type === 'equals') {
            let x = dayOf(con.value);
            if (!x) continue;
            if (x > todayD) x = todayD; // nothing lands in the future
            tightenLo(addDays(x, -sHi));
            tightenHi(addDays(x, -sLo));
            if (field !== anchorField) forcedDates[field] = fmtISODate(x);
            dateConstrained = true;
        } else if (con.type === 'onOrBefore') {
            const x = dayOf(con.value);
            if (x) { tightenHi(addDays(x, -sHi)); dateConstrained = true; }
        } else if (con.type === 'onOrAfter') {
            const x = dayOf(con.value);
            if (x) { tightenLo(addDays(x, -sLo)); dateConstrained = true; }
        } else if (con.type === 'between') {
            let a = dayOf(con.from), b = dayOf(con.to);
            if (!a || !b || a > b) continue;
            if (b > todayD) b = todayD;
            if (a > b) continue;
            tightenLo(addDays(a, -sLo));
            tightenHi(addDays(b, -sHi));
            dateConstrained = true;
        }
    }
    if (dateConstrained) {
        // keep inside the realistic last-12-months window; drop constraints
        // with no feasible range (better unconstrained than lint-failing)
        if (anchorLo < windowLo) anchorLo = windowLo;
        if (anchorHi > windowHi) anchorHi = windowHi;
        if (anchorLo > anchorHi) {
            console.warn('Date constraints have no feasible range - ignoring them');
            anchorLo = windowLo;
            anchorHi = windowHi;
            dateConstrained = false;
            for (const f of Object.keys(forcedDates)) delete forcedDates[f];
        }
    }

    const conEq = f => {
        const c = constraints[f];
        if (!c || c.type !== 'equals') return null;
        if (Array.isArray(c.value)) {
            return c.value.length ? choice(c.value) : null;
        }
        return c.value;
    };

    // ---- age constraints -> profile.ageYears range -----------------------
    // age value, unit and bin must agree, so numeric constraints shape the
    // profile's ageYears and the age block derives the rest from it.
    let ageLo = 0;
    let ageHi = 120;
    let ageConstrained = false;
    let ageRangeOk = true;
    function tightenAge(lo, hi) {
        ageConstrained = true;
        if (lo > ageLo) ageLo = lo;
        if (hi < ageHi) ageHi = hi;
        if (ageLo > ageHi) ageRangeOk = false;
    }
    for (const [field, con] of Object.entries(constraints)) {
        const rule = (realism.ageRules || []).find(r => r.age === field);
        if (rule && field in props) {
            absorbed.add(field);
            const prop = props[field];
            const solid = (prop.oneOf || []).find(
                b => !(b.type === 'string' && b.maxLength === 0)) || prop;
            const pmin = solid.minimum ?? 0;
            const pmax = solid.maximum ?? 120;
            const num = v => (typeof v === 'number' ? v : Number(v));
            if (con.type === 'equals' && !Array.isArray(con.value) &&
                    Number.isFinite(num(con.value))) {
                const v = num(con.value);
                tightenAge(Math.max(pmin, Math.floor(v)), Math.min(pmax, Math.ceil(v)));
            } else if (con.type === 'lessThan' && Number.isFinite(num(con.value))) {
                tightenAge(pmin, Math.min(pmax, Math.ceil(num(con.value)) - 1));
            } else if (con.type === 'greaterThan' && Number.isFinite(num(con.value))) {
                tightenAge(Math.max(pmin, Math.floor(num(con.value)) + 1), pmax);
            } else if (con.type === 'between' &&
                    Number.isFinite(num(con.from)) && Number.isFinite(num(con.to))) {
                tightenAge(Math.max(pmin, Math.floor(num(con.from))),
                    Math.min(pmax, Math.ceil(num(con.to))));
            }
        } else if (con.type === 'equals' && !Array.isArray(con.value) &&
                field in props) {
            // bin / unit constraints on this schema's age rules
            const ageRule = (realism.ageRules || []).find(
                r => (r.bin === field || r.unit === field) && (r.age in props));
            if (ageRule) {
                absorbed.add(field);
                if (field === ageRule.bin) {
                    const m = String(con.value).match(/^(\d+)\s*-\s*(\d+)$/);
                    if (m) tightenAge(Number(m[1]), Number(m[2]));
                    else if (String(con.value).trim() === '100+') tightenAge(100, 120);
                    // sentinel bins: absorbed but ignored (numeric age wins)
                } else if (field === ageRule.unit) {
                    const u = normText(con.value);
                    if (u.startsWith('month')) tightenAge(0, 0);
                    else if (u.startsWith('year')) tightenAge(1, 120);
                    // 'Day' and sentinels: absorbed but ignored
                }
            }
        }
    }
    if (ageConstrained && !ageRangeOk) {
        console.warn('Age constraints have no feasible range - ignoring them');
        ageLo = 0;
        ageHi = 120;
        ageConstrained = false;
    }

    const countryEnum = schemaEnum(props.geo_loc_name_country) || [];
    const provinceEnum = schemaEnum(props.geo_loc_name_state_province_territory) || [];

    const asList = v => (v == null ? [] : (Array.isArray(v) ? v : [v]));

    // Hotspots restricted to the schema's country enum.
    let hotspots = (realism.hotspots || [])
        .filter(h => countryEnum.length === 0 || countryEnum.includes(h.country));
    if (hotspots.length === 0) {
        hotspots = countryEnum.length > 0
            ? countryEnum.map(c => ({ country: c, weight: 1, provinces: [] }))
            : [{ country: null, weight: 1, provinces: [] }];
    }

    function provinceCandidates(country, strict = true) {
        const known = (hierarchyMap || {})[country];
        if (!known) return null;
        if (provinceEnum.length > 0) {
            return strict
                ? provinceEnum.filter(p => known.includes(p))
                : provinceEnum.filter(p => lenientProvinceMatch(p, known));
        }
        return [...known];
    }

    function pickGeo(countryPool = null, provinceRestrict = null) {
        const inPool = c => !countryPool || countryPool.includes(c);
        for (const strict of [true, false]) {
            for (let attempt = 0; attempt < 30; attempt++) {
                const spot = weightedChoice(hotspots);
                const country = spot.country;
                if (!country || !inPool(country)) continue;
                let candidates = provinceCandidates(country, strict);
                if (candidates === null) {
                    if (provinceRestrict) return { country, province: provinceRestrict };
                    if (provinceEnum.length > 0) return { country, province: choice(provinceEnum) };
                    return { country, province: null };
                }
                if (provinceRestrict) {
                    candidates = candidates.filter(p => p === provinceRestrict);
                }
                if (candidates.length === 0) continue;
                const preferred = (spot.provinces || []).filter(p => candidates.includes(p));
                return { country, province: choice(preferred.length > 0 ? preferred : candidates) };
            }
        }
        for (const country of countryEnum) {
            if (!inPool(country)) continue;
            let candidates = provinceCandidates(country);
            if (provinceRestrict && candidates) {
                candidates = candidates.filter(p => p === provinceRestrict);
            }
            if (candidates && candidates.length > 0) return { country, province: choice(candidates) };
        }
        // a province constraint without a country pulls the country to a fit
        if (provinceRestrict && !countryPool) {
            for (const country of countryEnum) {
                const cands = provinceCandidates(country);
                if (cands && cands.includes(provinceRestrict)) {
                    return { country, province: provinceRestrict };
                }
            }
        }
        // an explicit country wins over an incompatible province constraint
        if (countryPool && countryPool.length > 0) {
            const country = choice(countryPool);
            const cands = provinceCandidates(country);
            return {
                country,
                province: cands && cands.length > 0 ? choice(cands)
                    : (provinceEnum.length > 0 ? choice(provinceEnum) : null),
            };
        }
        return {
            country: countryEnum.length > 0 ? choice(countryEnum) : null,
            province: provinceEnum.length > 0 ? choice(provinceEnum) : null,
        };
    }

    // ---- geo constraints -> picker restrictions --------------------------
    // A city pins its country's pool; a province pins countries that really
    // contain it; an explicit country wins over an incompatible province.
    const mainCountryCon = conEq('geo_loc_name_country');
    const mainProvinceCon = conEq('geo_loc_name_state_province_territory');
    const cityField = geoCfg.city;
    const cityCon = (cityField in props && !schemaEnum(props[cityField]))
        ? conEq(cityField) : null;
    if (mainCountryCon) absorbed.add('geo_loc_name_country');
    if (mainProvinceCon) absorbed.add('geo_loc_name_state_province_territory');
    if (cityCon) absorbed.add(cityField);
    let countryPool = null;
    if (mainCountryCon) countryPool = [mainCountryCon];
    if (cityCon) {
        const cityCountries = Object.keys(cities)
            .filter(c => (cities[c] || []).includes(cityCon));
        if (cityCountries.length > 0) {
            countryPool = countryPool
                ? countryPool.filter(c => cityCountries.includes(c))
                : cityCountries;
        }
        if (countryPool && countryPool.length === 0) {
            // city does not exist in the pinned country: keep the country
            countryPool = mainCountryCon ? [mainCountryCon] : null;
        }
    }
    if (mainProvinceCon && !countryPool) {
        const fit = countryEnum.filter(c => {
            const cands = provinceCandidates(c);
            return cands && cands.includes(mainProvinceCon);
        });
        if (fit.length > 0) countryPool = fit;
    }

    // Pathogen-level enum preferences (validated against the schema below).
    const prefers = {};
    function prefer(field, values) {
        if (!(field in props)) return;
        const keeps = asList(values).filter(v => v);
        if (keeps.length > 0) prefers[field] = keeps;
    }
    prefer('organism', pathCfg.organism);
    prefer('host_disease', pathCfg.hostDisease);
    prefer('host_scientific_name', pathCfg.hostScientificName);
    prefer('second_host_scientific_name', pathCfg.secondHostScientificName);
    prefer('biospecimen', pathCfg.biospecimen);
    prefer('sequencing_instrument', pathCfg.sequencingInstrument);
    if ('specimen_source_material_category' in props) {
        const enumVals = schemaEnum(props.specimen_source_material_category) || [];
        const human = enumVals.filter(v => normText(v).includes('human'));
        prefers.specimen_source_material_category = [...asList(pathCfg.specimenSource), ...human];
    }
    const purposeF = 'purpose_of_sampling';
    const purposePrefs = asList(pathCfg.purposeOfSampling)
        .filter(p => (schemaEnum(props[purposeF]) || []).includes(p));
    if (purposePrefs.length > 0) prefers[purposeF] = purposePrefs;

    // ---- cluster sizes ---------------------------------------------------
    const share = Number(ccfg.share ?? 0.6);
    const sizeMin = Number(ccfg.sizeMin ?? 8);
    const sizeMax = Number(ccfg.sizeMax ?? 25);
    const target = Math.round(numRows * share);
    const sizes = [];
    let remaining = target;
    while (remaining >= 4) {
        let size = randInt(sizeMin, sizeMax);
        if (remaining - size < 4) size = remaining;
        if (size < 4) break;
        sizes.push(size);
        remaining -= size;
    }
    if (sizes.length === 0 && target >= 2 && target <= sizeMax) sizes.push(target);

    let studyId = null;
    if ('study_id' in props) {
        studyId = expandPattern(
            (patterns.byField || {}).study_id || 'STUDY-{stem}-{nn}',
            'study_id', { stem });
    }

    let isolateCounter = 0;
    const usedIsolateIds = new Set();
    function newIsolateId() {
        // A fresh id: the platform rejects a TSV that repeats one. Random
        // draws are retried; once the number space is crowded the row
        // counter is appended.
        isolateCounter += 1;
        const template = (patterns.byField || {}).isolate_id || '{stem}-{nnnn}';
        let candidate = expandPattern(template, 'isolate_id', { stem });
        for (let attempt = 1; usedIsolateIds.has(candidate) && attempt < 50; attempt += 1) {
            candidate = expandPattern(template, 'isolate_id', { stem });
        }
        if (usedIsolateIds.has(candidate)) candidate = `${candidate}-${isolateCounter}`;
        usedIsolateIds.add(candidate);
        return candidate;
    }

    function makeProfile(kind) {
        // Shared attributes of one outbreak cluster (or one sporadic row).
        const { country, province } = pickGeo(countryPool, mainProvinceCon);
        let city = null;
        const cityF = geoCfg.city;
        if (cityF in props && !schemaEnum(props[cityF]) && country && cities[country]) {
            city = (cityCon && cities[country].includes(cityCon))
                ? cityCon : choice(cities[country]);
        }
        const offsets = ccfg.collectionOffsetsDays || [5];
        let base = addDays(parseISODate(today), -choice(offsets));
        let window = randInt(...(ccfg.windowDays || [7, 21]));
        if (dateConstrained) {
            // fit the cluster window (or the sporadic point) inside the
            // allowed anchor range from the date constraints
            const span = Math.round((anchorHi - anchorLo) / 86400000);
            window = Math.min(window, Math.max(0, span));
            const cap = kind === 'cluster' ? addDays(anchorHi, -window) : anchorHi;
            if (cap.getTime() < anchorLo.getTime()) {
                base = anchorLo;
            } else {
                base = addDays(anchorLo,
                    randInt(0, Math.round((cap - anchorLo) / 86400000)));
            }
        }
        const profile = { kind, country, province, city, base, window, ids: {} };

        if (kind === 'cluster') {
            const ctx0 = { stem, country, city: city || '', isolate_id: '' };
            for (const idField of ['case_id', 'case_identifier', 'outbreak_id',
                'host_subject_id', 'second_host_subject_id']) {
                if (idField in props) {
                    const template = (patterns.byField || {})[idField];
                    if (template) profile.ids[idField] = expandPattern(template, idField, ctx0);
                }
            }
        }

        // host profile
        if ((realism.ageRules || []).some(r => r.age in props)) {
            profile.ageYears = ageConstrained
                ? randInt(ageLo, ageHi)
                : Math.min(120, Math.floor(triangular(0, 25, 90)));
        }
        for (const sexF of ['host_sex', 'subject_sex', 'host_gender']) {
            if (sexF in props) {
                profile.sex = pickEnum(props[sexF], ['Female', 'Male']);
                break;
            }
        }

        const collectorF = geoCfg.collector;
        if (collectorF in props && country) {
            profile.collector = pickCollector(props[collectorF], country);
        }

        // lineage / typing — shared inside a cluster (typing-group clustering)
        const lineageField = pathCfg.lineageField;
        if (lineageField in props && pathCfg.lineages) {
            const enumVals = schemaEnum(props[lineageField]);
            const hits = enumVals ? pathCfg.lineages.filter(v => enumVals.includes(v))
                : [...pathCfg.lineages];
            if (hits.length > 0) {
                profile.lineageField = lineageField;
                profile.lineage = choice(hits);
            }
        }
        const typing = {};
        for (const [f, vals] of Object.entries(pathCfg.typing || {})) {
            if (!(f in props) || !vals || vals.length === 0) continue;
            const enumVals = schemaEnum(props[f]);
            if (enumVals) {
                const hits = vals.filter(v => enumVals.includes(v));
                if (hits.length > 0) typing[f] = choice(hits);
            } else {
                typing[f] = choice(vals);
            }
        }
        profile.typing = typing;

        // clinical picture (shared within a cluster)
        const stateF = healthCfg.state;
        const onsetF = healthCfg.onset;
        if (stateF in props) {
            const enumVals = schemaEnum(props[stateF]) || [];
            let byState = Object.fromEntries(
                Object.entries(healthCfg.byState || {}).filter(([k]) => enumVals.includes(k)));
            const needsOnset = Boolean(onsetF) &&
                (required.includes(onsetF) || !blankAllowed(props[onsetF]));
            if (needsOnset) {
                byState = Object.fromEntries(
                    Object.entries(byState).filter(([, v]) => v.onset));
            }
            const missing = (healthCfg.missingValues || []).filter(m => enumVals.includes(m));
            if (missing.length > 0 && Math.random() < Number(healthCfg.missingShare ?? 0.05)) {
                profile.health = [choice(missing), null];
            } else if (Object.keys(byState).length > 0) {
                const keys = Object.keys(byState);
                const weights = keys.map(k => Math.max(Number(byState[k].share ?? 0.25), 0.01));
                const state = weightedPick(keys, weights);
                profile.health = [state, byState[state]];
            }
            const healthCon = conEq(stateF);
            if (healthCon && enumVals.includes(healthCon)) {
                absorbed.add(stateF);
                // spec from byState keeps onset/outcome coherent; a state
                // outside byState gets the safe no-spec treatment
                profile.health = [healthCon, byState[healthCon] || null];
            }
        }

        const statusF = vaccCfg.status;
        if (statusF in props) {
            const enumVals = schemaEnum(props[statusF]) || [];
            let byStatus = Object.fromEntries(
                Object.entries(vaccCfg.byStatus || {}).filter(([k]) => enumVals.includes(k)));
            const dateF = vaccCfg.date;
            if (dateF in props && Object.keys(byStatus).length > 0 &&
                    !blankAllowed(props[dateF])) {
                // schema forces a dose date: only statuses that supply one
                byStatus = Object.fromEntries(
                    Object.entries(byStatus).filter(([, v]) => v.dateOffsetDays));
                if (Object.keys(byStatus).length > 0) {
                    prefers[statusF] = Object.keys(byStatus);
                }
            }
            const missing = (vaccCfg.missingValues || []).filter(m => enumVals.includes(m));
            if (missing.length > 0 && Math.random() < Number(vaccCfg.missingShare ?? 0.1)) {
                profile.vaccination = [choice(missing), null];
            } else if (Object.keys(byStatus).length > 0) {
                const keys = Object.keys(byStatus);
                const weights = keys.map(k => Math.max(Number(byStatus[k].share ?? 0.33), 0.01));
                const status = weightedPick(keys, weights);
                profile.vaccination = [status, byStatus[status]];
            }
            const vaccCon = conEq(statusF);
            if (vaccCon && enumVals.includes(vaccCon)) {
                absorbed.add(statusF);
                profile.vaccination = [vaccCon, byStatus[vaccCon] || null];
            }
        }

        if (kind === 'cluster' && purposePrefs.length > 0) {
            const outbreak = purposePrefs.filter(p => normText(p).includes('outbreak'));
            if (outbreak.length > 0 &&
                    Math.random() < Number(ccfg.outbreakPurposeShare ?? 0.7)) {
                profile.purpose = outbreak[0];
            }
        }

        return profile;
    }

    function travelValues(collection, country) {
        const destF = travelCfg.destinationField;
        if (!(destF in props)) return {};
        const out = {};
        const histF = travelCfg.historyField;
        const histEnum = histF in props ? schemaEnum(props[histF]) : null;
        const noValues = (histEnum || []).filter(v => normText(v).startsWith('no'));
        const canTravel = histEnum === null ||
            histEnum.some(v => !normText(v).startsWith('no'));
        const destCon = conEq(destF);
        const histCon = histF in props ? conEq(histF) : null;
        const depF = travelCfg.departureField;
        const depPinned = depF in props && forcedDates[depF] !== undefined;
        if (destCon) absorbed.add(destF);
        if (histCon) absorbed.add(histF);
        // explicit constraints decide travel: an explicit "no" wins over a
        // destination or a pinned departure date (both imply travel)
        let travels;
        if (histCon) {
            travels = !normText(histCon).startsWith('no') && canTravel;
        } else if (destCon || depPinned) {
            travels = true;
        } else {
            travels = canTravel && Math.random() < Number(travelCfg.share ?? 0.15);
        }
        if (!travels && histEnum !== null && noValues.length === 0 &&
                !blankAllowed(props[histF])) {
            travels = canTravel; // the schema can only say "travelled"
        }
        const destEnum = schemaEnum(props[destF]) || [];
        if (travels) {
            const foreign = destEnum.filter(c => c !== country);
            const pool = foreign.length > 0 ? foreign : countryEnum.filter(c => c !== country);
            if (destCon && destCon !== country &&
                    (destEnum.length === 0 || destEnum.includes(destCon))) {
                out[destF] = destCon;
            } else if (pool.length > 0) {
                out[destF] = choice(pool);
            }
            if (depF in props && !depPinned) {
                const [lo, hi] = travelCfg.departureOffsetDays || [7, 90];
                out[depF] = fmtISODate(addDays(parseISODate(collection), -randInt(lo, hi)));
            }
            if (histF in props) {
                if (histCon && !normText(histCon).startsWith('no')) {
                    out[histF] = histCon;
                } else {
                    let want = (travelCfg.historyTravelValues || ['Yes'])
                        .filter(v => (histEnum || []).includes(v));
                    if (want.length === 0 && histEnum) {
                        want = histEnum.filter(v => !normText(v).startsWith('no'));
                    }
                    if (want.length > 0) out[histF] = choice(want);
                    else if (histEnum === null) out[histF] = 'Yes';
                }
            }
        } else {
            if (histF in props) {
                if (histCon) out[histF] = histCon;
                else if (noValues.length > 0) out[histF] = choice(noValues);
                else if (histEnum === null) out[histF] = 'No';
            }
            if (blankAllowed(props[destF])) out[destF] = '';
            else if (country && (destEnum.length === 0 || destEnum.includes(country))) {
                out[destF] = country;
            }
            if (depF in props && blankAllowed(props[depF]) && !depPinned) out[depF] = '';
        }
        return out;
    }

    function buildPlan(profile) {
        let collectionDate = profile.base;
        if (profile.kind === 'cluster') {
            collectionDate = addDays(profile.base, randInt(0, profile.window));
        }
        const todayD = parseISODate(today);
        if (collectionDate.getTime() > todayD.getTime()) collectionDate = todayD;
        const collection = fmtISODate(collectionDate);

        const isolateId = newIsolateId();
        const ctx = {
            stem, isolate_id: isolateId,
            country: profile.country, city: profile.city || '',
        };
        const values = {};
        if ('isolate_id' in props) values.isolate_id = isolateId;
        if (studyId !== null) values.study_id = studyId;
        Object.assign(values, profile.ids);

        // geography — each country/province group independent (the old single
        // rowContext.country bug is gone)
        const mainCountry = profile.country;
        for (const group of geoCfg.groups || []) {
            const cF = group.country, pF = group.province;
            const isMain = cF === 'geo_loc_name_country';
            const cCon = cF in props ? conEq(cF) : null;
            const pCon = pF in props ? conEq(pF) : null;
            if (cCon) absorbed.add(cF);
            if (pCon) absorbed.add(pF);
            // a constrained province pulls its group's country to a fit
            // (unless the country itself is constrained — country wins)
            if (pCon && !cCon && cF in props && !(isMain && mainCountryCon)) {
                const fit = countryEnum.find(c => {
                    const cands = provinceCandidates(c);
                    return cands && cands.includes(pCon);
                });
                if (fit) values[cF] = fit;
            }
            if (cF in props && (isMain || mainCountry)) {
                if (cCon) {
                    values[cF] = cCon;
                } else if (isMain || Math.random() < Number(geoCfg.secondarySameCountryShare ?? 0.8)) {
                    values[cF] = mainCountry;
                } else {
                    const others = hotspots.map(h => h.country).filter(c => c !== mainCountry);
                    values[cF] = others.length > 0 ? choice(others) : mainCountry;
                }
            }
            if (pF in props && (pCon || profile.province)) {
                if (pCon) {
                    const cands = provinceCandidates(values[cF]);
                    if (!cands || cands.includes(pCon)) {
                        values[pF] = pCon;
                    } else if (isMain || values[cF] === mainCountry) {
                        values[pF] = profile.province;
                    } else if (cands.length > 0) {
                        values[pF] = choice(cands);
                    }
                } else if (isMain || values[cF] === mainCountry) {
                    values[pF] = profile.province;
                } else {
                    const candidates = provinceCandidates(values[cF]);
                    if (candidates && candidates.length > 0) values[pF] = choice(candidates);
                    else if (provinceEnum.length > 0) values[pF] = choice(provinceEnum);
                }
            }
        }
        const cityF = geoCfg.city;
        if (cityF in props && profile.city && !schemaEnum(props[cityF])) {
            values[cityF] = profile.city;
        }

        // dates — everything derived from this row's collection date
        Object.assign(values, deriveDates(collection, props, dateCfg));
        // '=' date constraints pin specific derived dates; the anchor-range
        // math guarantees they still sit inside their dateRules window
        for (const [f, v] of Object.entries(forcedDates)) {
            if (f in props) values[f] = v;
        }

        // clinical picture
        const health = profile.health;
        const stateF = healthCfg.state;
        const onsetF = healthCfg.onset;
        if (health) {
            const [state, spec] = health;
            if (stateF in props) values[stateF] = state;
            if (onsetF in props) {
                if (spec && spec.onset) {
                    let [lo, hi] = spec.onset;
                    const [gLo, gHi] = (dateCfg.before || {})[onsetF] || [lo, hi];
                    lo = Math.max(lo, gLo);
                    hi = Math.min(hi, gHi);
                    if (lo > hi) { lo = gLo; hi = gHi; }
                    values[onsetF] = fmtISODate(addDays(collectionDate, -randInt(lo, hi)));
                } else {
                    values[onsetF] = '';
                }
            }
            for (const outF of healthCfg.outcomes || []) {
                if (!(outF in props)) continue;
                const enumVals = schemaEnum(props[outF]) || [];
                let choices = spec ? (spec.outcome || []).filter(v => enumVals.includes(v)) : [];
                if (choices.length === 0) {
                    // never contradict the state with an outcome choice
                    const avoid = normText(state) !== 'deceased' ? 'deceased' : null;
                    choices = enumVals.filter(v => !isSentinel(v) && normText(v) !== avoid);
                }
                if (choices.length > 0) values[outF] = choice(choices);
            }
        } else if (stateF in props) {
            // schema wording outside byState: keep onset consistent anyway
            const state = pickEnum(props[stateF]);
            values[stateF] = state;
            if (onsetF in props) {
                if (['symptomatic', 'deceased'].includes(normText(state))) {
                    const [lo, hi] = (dateCfg.before || {})[onsetF] || [1, 14];
                    values[onsetF] = fmtISODate(addDays(collectionDate, -randInt(lo, hi)));
                } else {
                    values[onsetF] = '';
                }
            }
            for (const outF of healthCfg.outcomes || []) {
                if (!(outF in props)) continue;
                const enumVals = schemaEnum(props[outF]) || [];
                const avoid = normText(state) !== 'deceased' ? 'deceased' : null;
                const choices = enumVals.filter(v => !isSentinel(v) && normText(v) !== avoid);
                if (choices.length > 0) values[outF] = choice(choices);
            }
        }

        // vaccination — status <-> doses <-> last-dose date agree
        const vaccination = profile.vaccination;
        if (vaccination) {
            const [status, spec] = vaccination;
            const statusF = vaccCfg.status, dosesF = vaccCfg.doses, dateF = vaccCfg.date;
            if (statusF in props) values[statusF] = status;
            if (spec) {
                if (dosesF in props) {
                    const want = spec.doses || [0, 0];
                    let dose = randInt(want[0], want[want.length - 1]);
                    const prop = props[dosesF];
                    if (prop.maximum !== undefined) dose = Math.min(dose, prop.maximum);
                    if (prop.minimum !== undefined) dose = Math.max(dose, prop.minimum);
                    values[dosesF] = dose;
                }
                if (dateF in props) {
                    if (spec.dateOffsetDays) {
                        const [lo, hi] = spec.dateOffsetDays;
                        values[dateF] = fmtISODate(addDays(collectionDate, -randInt(lo, hi)));
                    } else if (blankAllowed(props[dateF])) {
                        values[dateF] = '';
                    }
                }
            } else {
                if (dosesF in props && blankAllowed(props[dosesF])) values[dosesF] = '';
                if (dateF in props && blankAllowed(props[dateF])) values[dateF] = '';
            }
        }

        // travel
        Object.assign(values, travelValues(collection, profile.country));

        // age / unit / bin — bin derived from the age (see realism.json)
        for (const rule of realism.ageRules || []) {
            const ageF = rule.age;
            if (!(ageF in props) || profile.ageYears === undefined) continue;
            const unitF = rule.unit, binF = rule.bin;
            const unitEnum = unitF in props ? schemaEnum(props[unitF]) : null;
            const months = (unitEnum || []).filter(v => normText(v).startsWith('month'));
            const yearLabels = (unitEnum || []).filter(v => normText(v).startsWith('year'));
            let yearsForBin = profile.ageYears;
            if (profile.ageYears < 1 && months.length > 0) {
                values[ageF] = randInt(0, 11);
                values[unitF] = choice(months);
                yearsForBin = 0;
            } else {
                values[ageF] = profile.ageYears;
                if (yearLabels.length > 0) values[unitF] = choice(yearLabels);
                else if (unitEnum) {
                    const real = unitEnum.filter(v => !isSentinel(v));
                    if (real.length > 0) values[unitF] = choice(real);
                }
            }
            if (binF in props) {
                const binEnum = schemaEnum(props[binF]) || [];
                let label;
                if (yearsForBin >= 100) label = '100+';
                else {
                    const lo = Math.floor(yearsForBin / 10) * 10;
                    label = `${lo} - ${lo + 9}`;
                }
                if (binEnum.includes(label)) values[binF] = label;
            }
        }

        // host subject ids for sporadic rows (cluster ids already set)
        if (profile.kind === 'sporadic') {
            for (const idF of ['host_subject_id', 'second_host_subject_id']) {
                if (idF in props && !(idF in values)) {
                    const template = (patterns.byField || {})[idF];
                    if (template) values[idF] = expandPattern(template, idF, ctx);
                }
            }
        }
        for (const sexF of ['host_sex', 'subject_sex', 'host_gender']) {
            if (sexF in props && profile.sex) values[sexF] = profile.sex;
        }
        const collectorF = geoCfg.collector;
        if (collectorF in props && profile.collector) values[collectorF] = profile.collector;
        if (profile.lineage) values[profile.lineageField] = profile.lineage;
        Object.assign(values, profile.typing || {});
        if (profile.purpose) values[purposeF] = profile.purpose;

        return { values, collection, prefers, pairParents, ctx, absorbed };
    }

    const plans = [];
    for (const size of sizes) {
        const profile = makeProfile('cluster');
        for (let k = 0; k < size; k++) plans.push(buildPlan(profile));
    }
    while (plans.length < numRows) plans.push(buildPlan(makeProfile('sporadic')));
    // Fisher-Yates shuffle (Python: random.shuffle)
    for (let i = plans.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [plans[i], plans[j]] = [plans[j], plans[i]];
    }
    return plans.slice(0, numRows);
}

function generateDummyData(schema, numRows, submissionName, constraints, errorConfig, numFastaFiles, allowBlankFastaHeaders = false, schemaStem = 'data') {
    const properties = schema.properties || {};
    const required = schema.required || [];
    const data = [];
    const submissionBase = submissionName.replace(/\s+/g, '_').toUpperCase();

    // Calculate which FASTA file each row should belong to
    const rowsPerFasta = Math.floor(numRows / numFastaFiles);
    const remainder = numRows % numFastaFiles;

    const shouldAddErrors = errorConfig.enabled;
    const errorRate = errorConfig.rate / 100;
    const errorTypes = errorConfig.types;

    // Cluster-aware row plans (realism.json) — same engine as the CLI;
    // constraints feed the planner so derived fields stay coherent
    const plans = planRows(numRows, schema, schemaStem, countryToProvincesMap || {}, constraints);

    for (let i = 0; i < numRows; i++) {
        const plan = plans[i];
        const row = {};
        const addErrorToThisRow = shouldAddErrors && Math.random() < errorRate;

        // Calculate which FASTA file index this row belongs to
        let fastaFileNum = 1;
        if (numFastaFiles > 1) {
            // Distribute rows: first (remainder) files get (rowsPerFasta + 1) rows, rest get rowsPerFasta
            let cumulativeRows = 0;
            for (let f = 1; f <= numFastaFiles; f++) {
                const thisFileRows = rowsPerFasta + (f <= remainder ? 1 : 0);
                if (i < cumulativeRows + thisFileRows) {
                    fastaFileNum = f;
                    break;
                }
                cumulativeRows += thisFileRows;
            }
        }

        for (const [propName, propDetails] of Object.entries(properties)) {
            let value;
            // absorbed fields were applied by the planner (coherently);
            // everything else keeps the fill-time override
            const constraint = plan.absorbed.has(propName) ? null : constraints[propName];

            if (propName === 'fasta_file_name') {
                value = `${submissionBase}_FILE_${fastaFileNum}.fasta`;
                row._fastaFileNumber = fastaFileNum;
            } else if (propName === 'fasta_header_name') {
                // Store the actual header for FASTA file generation
                row._actualFastaHeader = plan.ctx.isolate_id;
                // Use blank value in TSV if allowBlankFastaHeaders is enabled, otherwise use isolate ID
                value = allowBlankFastaHeaders ? '' : plan.ctx.isolate_id;
            } else if (propName in plan.values) {
                value = plan.values[propName];
                if (constraint) {
                    const cv = applyConstraint(constraint, propDetails);
                    if (cv !== null) value = cv;
                }
            } else {
                value = generateDummyValue(propName, propDetails, plan, constraint);
            }

            if (addErrorToThisRow && Math.random() < 0.3) {
                value = injectError(value, propDetails, errorTypes);
            }
            row[propName] = value;
        }

        // Ensure required fields are filled (never on error-injected rows)
        if (!addErrorToThisRow) {
            for (const req of required) {
                if (req in properties && (row[req] === undefined || row[req] === null || row[req] === '')) {
                    const reqCon = plan.absorbed.has(req) ? null : constraints[req];
                    row[req] = generateDummyValue(req, properties[req], plan, reqCon, true);
                }
            }

            // other_* coupling — only filled when the parent is 'Other'
            const otherValue = normText((realismRules && realismRules.fieldPairOtherValue) || 'Other');
            for (const [child, parent] of Object.entries((realismRules && realismRules.fieldPairs) || {})) {
                if (!(child in properties) || !(parent in properties)) continue;
                const parentVal = row[parent];
                if (typeof parentVal === 'string' && normText(parentVal) === otherValue) {
                    if (!row[child]) {
                        row[child] = expandPattern(
                            (realismRules && realismRules.fieldPairOtherText) || 'Other {label}',
                            child, { ...plan.ctx, label: humanLabel(parent) });
                    }
                } else {
                    row[child] = '';
                }
            }
        }
        data.push(row);
    }
    return data;
}

function dataToTSV(data) {
    if (data.length === 0) return '';
    const internalFields = ['_originalFastaFile', '_actualFastaHeader', '_fastaFileNumber'];
    const headers = Object.keys(data[0]).filter(h => !internalFields.includes(h));
    let tsv = headers.join('\t') + '\n';
    for (const row of data) {
        const values = headers.map(header => {
            const value = row[header];
            if (Array.isArray(value)) return value.join(', ');
            return value;
        });
        tsv += values.join('\t') + '\n';
    }
    return tsv;
}

const logDiv = document.getElementById('log');
function clearLog() { logDiv.innerHTML = ''; logDiv.classList.remove('hidden'); }
function log(message, type = 'info') {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
    logDiv.appendChild(entry);
    logDiv.scrollTop = logDiv.scrollHeight;
}

// --- Visual field-constraints builder -------------------------------------
// Replaces the old free-text textarea: rows of [field][operator][value]
// dropdowns populated from the selected schema. Same constraints object shape
// the generator has always consumed ({field: {type, value}}).
let schemaProperties = {};
let schemaRequired = [];
let schemaLoadToken = 0;

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
}

function fillConstraintFieldOptions(select) {
    const fields = Object.keys(schemaProperties);
    if (fields.length === 0) {
        select.innerHTML = '<option value="">Select a schema first…</option>';
        select.disabled = true;
        return;
    }
    select.disabled = false;
    select.innerHTML = fields.map(field => {
        const name = schemaProperties[field].name;
        const required = schemaRequired.includes(field) ? ' *' : '';
        const label = (name ? `${name} — ${field}` : field) + required;
        return `<option value="${escapeHtml(field)}">${escapeHtml(label)}</option>`;
    }).join('');
}

function constraintFieldKind(field, prop) {
    if (!prop) return 'text';
    const enumVals = schemaEnum(prop);
    if (enumVals && enumVals.length > 0) return 'enum';
    if (isDateProp(field, prop)) return 'date';
    const solid = (prop.oneOf || []).find(b => !(b.type === 'string' && b.maxLength === 0)) || prop;
    if (solid.type === 'number' || solid.type === 'integer' ||
        prop.type === 'number' || prop.type === 'integer') return 'number';
    return 'text';
}

function buildValueInput(kind, prop, previous, placeholder) {
    let input;
    if (kind === 'enum') {
        input = document.createElement('select');
        input.innerHTML = schemaEnum(prop).map(v =>
            `<option value="${escapeHtml(String(v))}">${escapeHtml(String(v))}</option>`).join('');
        if (previous && [...input.options].some(o => o.value === previous)) {
            input.value = previous;
        }
    } else if (kind === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        // limits may sit on a oneOf branch rather than the property itself
        const solid = (prop.oneOf || []).find(
            b => !(b.type === 'string' && b.maxLength === 0)) || prop;
        if (solid.minimum !== undefined) input.min = solid.minimum;
        if (solid.maximum !== undefined) input.max = solid.maximum;
        input.placeholder = placeholder || 'number';
        input.value = previous;
    } else if (kind === 'date') {
        input = document.createElement('input');
        input.type = 'date';
        if (/^\d{4}-\d{2}-\d{2}$/.test(previous || '')) input.value = previous;
    } else {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = placeholder || 'value';
        input.value = previous || '';
    }
    input.className = 'c-value-input';
    return input;
}

function syncConstraintRow(row) {
    // Rebuild the operator + value controls for the row's selected field,
    // preserving previous values when they still make sense. 'between' shows
    // a two-input range control.
    const fieldSel = row.querySelector('.c-field');
    const opSel = row.querySelector('.c-op');
    const valueHost = row.querySelector('.c-value');
    const prop = schemaProperties[fieldSel.value];
    const previousValues = [...valueHost.querySelectorAll('.c-value-input')]
        .map(i => i.value);

    if (!prop) {
        opSel.innerHTML = '<option>=</option>';
        opSel.disabled = true;
        valueHost.innerHTML = '';
        return;
    }

    const kind = constraintFieldKind(fieldSel.value, prop);
    const ops = kind === 'number' ? ['=', '<', '>', 'between']
        : kind === 'date' ? ['=', '<=', '>=', 'between']
            : ['='];
    const opLabel = o => (o === '<' ? '&lt;' : o === '>' ? '&gt;'
        : o === '<=' ? '&le;' : o === '>=' ? '&ge;' : o);
    const previousOp = opSel.value;
    opSel.innerHTML = ops.map(o => `<option value="${o}">${opLabel(o)}</option>`).join('');
    opSel.disabled = ops.length === 1;
    if (ops.includes(previousOp)) opSel.value = previousOp;

    valueHost.innerHTML = '';
    if (opSel.value === 'between') {
        const wrap = document.createElement('div');
        wrap.className = 'c-value-range';
        wrap.style.cssText = 'display:grid;grid-template-columns:1fr auto 1fr;' +
            'gap:4px;align-items:center;width:100%';
        const from = buildValueInput(kind, prop, previousValues[0] || '', 'from');
        const sep = document.createElement('span');
        sep.textContent = '\u2013';
        sep.style.cssText = 'color:#888;text-align:center';
        const to = buildValueInput(kind, prop, previousValues[1] || '', 'to');
        wrap.append(from, sep, to);
        valueHost.appendChild(wrap);
    } else {
        valueHost.appendChild(buildValueInput(kind, prop, previousValues[0] || ''));
    }
}

function refreshConstraintEmptyState() {
    const host = document.getElementById('constraintRows');
    document.getElementById('constraintEmpty').style.display =
        host.children.length ? 'none' : '';
}

function addConstraintRow() {
    const host = document.getElementById('constraintRows');
    const row = document.createElement('div');
    row.className = 'constraint-row';
    row.innerHTML =
        '<select class="c-field" aria-label="Field"></select>' +
        '<select class="c-op" aria-label="Operator"><option>=</option></select>' +
        '<div class="c-value"></div>' +
        '<button type="button" class="c-remove" title="Remove constraint" ' +
        'aria-label="Remove constraint">&times;</button>';
    host.appendChild(row);
    fillConstraintFieldOptions(row.querySelector('.c-field'));
    syncConstraintRow(row);
    row.querySelector('.c-field').addEventListener('change', () => syncConstraintRow(row));
    row.querySelector('.c-op').addEventListener('change', () => syncConstraintRow(row));
    row.querySelector('.c-remove').addEventListener('click', () => {
        row.remove();
        refreshConstraintEmptyState();
    });
    refreshConstraintEmptyState();
}

function updateConstraintRowsForSchema() {
    document.querySelectorAll('#constraintRows .constraint-row').forEach(row => {
        const fieldSel = row.querySelector('.c-field');
        const previous = fieldSel.value;
        fillConstraintFieldOptions(fieldSel);
        if (previous && [...fieldSel.options].some(o => o.value === previous)) {
            fieldSel.value = previous;
        }
        syncConstraintRow(row);
    });
}

function readConstraintRows() {
    // Same object shape the generator has always consumed. Repeating a field
    // with '=' collects an array (one is picked at random); 'between' becomes
    // {from, to}; <=/>= become onOrBefore/onOrAfter (dates).
    const constraints = {};
    const equalsSeen = new Set();
    document.querySelectorAll('#constraintRows .constraint-row').forEach(row => {
        const field = row.querySelector('.c-field').value;
        const op = row.querySelector('.c-op').value;
        const inputs = [...row.querySelectorAll('.c-value-input')];
        if (!field || inputs.length === 0) return;
        const asNum = el => (el.type === 'number' ? Number(el.value) : el.value);

        if (op === 'between') {
            if (inputs.length < 2) return;
            const [a, b] = inputs;
            if (a.value === '' || b.value === '') return;
            let from = asNum(a), to = asNum(b);
            if (from > to) [from, to] = [to, from];
            constraints[field] = { type: 'between', from, to };
            return;
        }

        const input = inputs[0];
        if (input.value === '' || input.value === undefined) return;
        if (op === '=') {
            const value = asNum(input);
            if (equalsSeen.has(field)) {
                const existing = constraints[field].value;
                constraints[field] = {
                    type: 'equals',
                    value: Array.isArray(existing) ? [...existing, value] : [existing, value],
                };
            } else {
                constraints[field] = { type: 'equals', value };
                equalsSeen.add(field);
            }
        } else if (op === '<') {
            constraints[field] = { type: 'lessThan', value: Number(input.value) };
        } else if (op === '>') {
            constraints[field] = { type: 'greaterThan', value: Number(input.value) };
        } else if (op === '<=') {
            constraints[field] = { type: 'onOrBefore', value: input.value };
        } else if (op === '>=') {
            constraints[field] = { type: 'onOrAfter', value: input.value };
        }
    });
    return constraints;
}

async function loadSchemaForConstraints(schemaFile) {
    const token = ++schemaLoadToken;
    if (!schemaFile) {
        schemaProperties = {};
        schemaRequired = [];
        updateConstraintRowsForSchema();
        return;
    }
    try {
        const response = await fetch(`/api/schema/${schemaFile}`);
        const schema = await response.json();
        if (token !== schemaLoadToken) return; // a newer selection won
        schemaProperties = schema.properties || {};
        schemaRequired = schema.required || [];
        updateConstraintRowsForSchema();
    } catch (error) {
        console.error('Failed to load schema for constraints:', error);
    }
}

document.getElementById('addConstraintBtn').addEventListener('click', addConstraintRow);
document.getElementById('schemaFile').addEventListener('change',
    e => loadSchemaForConstraints(e.target.value));

// --- Preset constraint bundles --------------------------------------------
// Schema-aware: values are resolved against the loaded schema's enums so a
// preset never produces an invalid value; fields the schema lacks are skipped.

function buildPreset(name) {
    const props = schemaProperties;
    const has = f => f in props;
    const enumOf = f => schemaEnum(props[f]);
    const specs = [];
    const today = parseISODate(todayStr());
    const iso = d => fmtISODate(d);
    const enumMatch = (f, re) => {
        const vals = enumOf(f) || [];
        return vals.find(v => re.test(String(v))) || null;
    };
    const hotCountry = () => {
        const hot = (realismRules && realismRules.hotspots) || [];
        const enumVals = enumOf('geo_loc_name_country') || [];
        const found = hot.find(h => enumVals.includes(h.country));
        return found ? found.country : (enumVals[0] || null);
    };
    const foreignDest = () => {
        const enumVals = enumOf('geo_loc_name_country') || [];
        const hot = new Set(((realismRules && realismRules.hotspots) || [])
            .map(h => h.country));
        const others = enumVals.filter(c => !hot.has(c));
        return others.length ? choice(others) : (enumVals[0] || null);
    };

    switch (name) {
        case 'outbreak': {
            if (has('sample_collection_date')) {
                specs.push({
                    field: 'sample_collection_date', op: 'between',
                    from: iso(addDays(today, -90)), to: iso(today),
                });
            }
            const purpose = enumMatch('purpose_of_sampling', /outbreak/i);
            if (purpose) specs.push({ field: 'purpose_of_sampling', op: '=', value: purpose });
            const country = hotCountry();
            if (country) specs.push({ field: 'geo_loc_name_country', op: '=', value: country });
            break;
        }
        case 'travel': {
            if (has('travel_history')) {
                const enumVals = enumOf('travel_history');
                let hist = null;
                if (enumVals) {
                    hist = enumVals.find(v => /yes/i.test(String(v)))
                        || enumVals.find(v => !normText(v).startsWith('no'));
                } else {
                    hist = 'Yes'; // free-text field
                }
                if (hist) specs.push({ field: 'travel_history', op: '=', value: hist });
            }
            if (has('destination_of_most_recent_travel_country')) {
                const dest = foreignDest();
                if (dest) {
                    specs.push({
                        field: 'destination_of_most_recent_travel_country',
                        op: '=', value: dest,
                    });
                }
            }
            if (has('most_recent_departure_date')) {
                specs.push({
                    field: 'most_recent_departure_date', op: '>=',
                    value: iso(addDays(today, -180)),
                });
            }
            break;
        }
        case 'single-country': {
            const country = hotCountry();
            if (country) specs.push({ field: 'geo_loc_name_country', op: '=', value: country });
            break;
        }
        case 'recent': {
            if (has('sample_collection_date')) {
                specs.push({
                    field: 'sample_collection_date', op: '>=',
                    value: iso(addDays(today, -30)),
                });
            }
            break;
        }
        case 'vaccinated': {
            let status = enumMatch('vaccination_status', /fully/i);
            if (!status) {
                status = (enumOf('vaccination_status') || []).find(v =>
                    /vaccin/i.test(String(v)) && !/^(not|un|no)\b/i.test(String(v))) || null;
            }
            if (!status) status = enumMatch('vaccination_status', /vaccin/i);
            if (status && has('vaccination_status')) {
                specs.push({ field: 'vaccination_status', op: '=', value: status });
            }
            break;
        }
        case 'pediatric': {
            const rule = ((realismRules && realismRules.ageRules) || [])
                .find(r => r.age in props);
            if (rule) specs.push({ field: rule.age, op: '<', value: 5 });
            break;
        }
        default:
            return [];
    }
    return specs.filter(s => s.field in props);
}

function setConstraintRows(specs) {
    const host = document.getElementById('constraintRows');
    host.innerHTML = '';
    for (const spec of specs) {
        addConstraintRow();
        const row = host.lastElementChild;
        const fieldSel = row.querySelector('.c-field');
        fieldSel.value = spec.field;
        fieldSel.dispatchEvent(new Event('change')); // rebuilds op + value
        const opSel = row.querySelector('.c-op');
        if ([...opSel.options].some(o => o.value === spec.op)) {
            opSel.value = spec.op;
            opSel.dispatchEvent(new Event('change'));
        }
        const inputs = row.querySelectorAll('.c-value-input');
        if (spec.op === 'between') {
            if (inputs[0]) inputs[0].value = spec.from ?? '';
            if (inputs[1]) inputs[1].value = spec.to ?? '';
        } else if (inputs[0]) {
            inputs[0].value = spec.value ?? '';
        }
    }
    refreshConstraintEmptyState();
}

const presetSelect = document.getElementById('constraintPreset');
if (presetSelect) {
    presetSelect.addEventListener('change', e => {
        const name = e.target.value;
        if (!name) return;
        const label = e.target.selectedOptions[0]
            ? e.target.selectedOptions[0].textContent : name;
        if (Object.keys(schemaProperties).length === 0) {
            log('Select a schema before applying a preset', 'error');
            e.target.value = '';
            return;
        }
        const specs = buildPreset(name);
        if (specs.length === 0) {
            log(`Preset "${label}" does not apply to this schema`, 'error');
            e.target.value = '';
            return;
        }
        setConstraintRows(specs);
        log(`Applied preset: ${label} (${specs.length} constraint${specs.length > 1 ? 's' : ''})`, 'success');
    });
}

document.getElementById('addErrors').addEventListener('change', function(e) {
    const errorOptions = document.getElementById('errorOptions');
    if (e.target.checked) errorOptions.classList.remove('hidden');
    else errorOptions.classList.add('hidden');
});

async function loadSchemas() {
    try {
        const response = await fetch('/api/schemas');
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        const text = await response.text();
        console.log('Raw response:', text);
        const schemas = JSON.parse(text);
        console.log('Parsed schemas:', schemas);
        
        if (!Array.isArray(schemas)) {
            throw new Error('Schemas response is not an array');
        }
        
        const select = document.getElementById('schemaFile');
        select.innerHTML = '<option value="">Select a schema...</option>';
        schemas.forEach(schema => {
            const option = document.createElement('option');
            option.value = schema;
            option.textContent = schema.replace('.json', '');
            select.appendChild(option);
        });
    } catch (error) {
        console.error('Failed to load schemas:', error);
        document.getElementById('schemaFile').innerHTML = '<option value="">Error loading schemas</option>';
    }
}

async function loadRealismRules() {
    try {
        const [r, c] = await Promise.all([fetch('/realism.json'), fetch('/cities.json')]);
        realismRules = await r.json();
        cityMap = (await c.json()).cities || {};
        console.log('Loaded realism rules v' + realismRules.version +
            ', ' + Object.keys(cityMap).length + ' city lists');
    } catch (error) {
        console.error('Failed to load realism rules:', error);
        realismRules = realismRules || {};
        cityMap = cityMap || {};
    }
}

async function initializeApp() {
    // Load country-to-provinces mapping
    countryToProvincesMap = await loadCountryProvincesMapping();
    // Load shared realism rules (realism.json / cities.json)
    await loadRealismRules();
    // Load schemas
    await loadSchemas();
}

initializeApp();

// --- generate / download split ---------------------------------------------
// Generate builds rows in memory and previews them right away; Download packs
// the current rows (+ FASTA) into the ZIP. After the first Generate, any form
// change regenerates live (debounced), so the map follows along as you tweak.

let generatedRows = null;   // raw rows (arrays + _-internals intact)
let generatedMeta = null;   // { tsvName, zipName }
let schemaCache = new Map();
let autoRegenTimer = null;
let generateRunId = 0;
let hasGenerated = false;

function readFormConfig() {
    const submissionName = document.getElementById('submissionName').value.trim();
    const schemaFile = document.getElementById('schemaFile').value;
    const numRows = parseInt(document.getElementById('numRows').value, 10);
    const fileCount = parseInt(document.getElementById('fileCount').value, 10);
    const zipName = document.getElementById('zipName').value.trim() || 'output.zip';
    const addErrors = document.getElementById('addErrors').checked;
    const allowBlankFastaHeaders = document.getElementById('allowBlankFastaHeaders').checked;
    if (!schemaFile || !Number.isFinite(numRows) || numRows < 1) return null;
    const constraints = readConstraintRows();
    const errorConfig = {
        enabled: addErrors,
        rate: addErrors ? parseInt(document.getElementById('errorRate').value, 10) : 0,
        types: [],
    };
    if (addErrors) {
        if (document.getElementById('errorMissing').checked) errorConfig.types.push('missing');
        if (document.getElementById('errorInvalidDate').checked) errorConfig.types.push('invalidDate');
        if (document.getElementById('errorOutOfRange').checked) errorConfig.types.push('outOfRange');
        if (document.getElementById('errorInvalidEnum').checked) errorConfig.types.push('invalidEnum');
        if (document.getElementById('errorWrongType').checked) errorConfig.types.push('wrongType');
    }
    return {
        submissionName, schemaFile, numRows,
        fileCount: Number.isFinite(fileCount) && fileCount > 0 ? fileCount : 1,
        zipName, constraints, errorConfig, allowBlankFastaHeaders,
        tsvName: `${(submissionName || 'data').replace(/\s+/g, '_').toLowerCase()}.tsv`,
    };
}

async function loadSchemaCached(schemaFile) {
    if (!schemaCache.has(schemaFile)) {
        const response = await fetch(`/api/schema/${schemaFile}`);
        schemaCache.set(schemaFile, await response.json());
    }
    return schemaCache.get(schemaFile);
}

function rowsToPreview(data) {
    const previewRows = [];
    for (const row of data) {
        const o = {};
        for (const [k, v] of Object.entries(row)) {
            if (k.startsWith('_')) continue;
            o[k] = Array.isArray(v) ? v.join(', ')
                : (v === null || v === undefined ? '' : String(v));
        }
        previewRows.push(o);
    }
    return previewRows;
}

function updateDownloadButton() {
    const btn = document.getElementById('downloadBtn');
    if (btn) btn.disabled = !generatedRows;
}

async function generateData(fromUser) {
    const cfg = readFormConfig();
    if (!cfg) {
        if (fromUser) log('Select a schema and set a row count first', 'error');
        return false;
    }
    const runId = ++generateRunId;
    const generateBtn = document.getElementById('generateBtn');
    if (fromUser) {
        clearLog();
        generateBtn.disabled = true;
        generateBtn.textContent = 'Generating…';
        if (Object.keys(cfg.constraints).length > 0) {
            log(`Applied constraints to ${Object.keys(cfg.constraints).length} field(s)`, 'info');
        }
        if (cfg.allowBlankFastaHeaders) {
            log('Blank fasta_header_name values enabled (all rows)', 'info');
        }
        if (cfg.errorConfig.enabled) {
            log(`Error injection enabled: ${cfg.errorConfig.rate}% of rows`, 'info');
        }
        log('Loading JSON schema...', 'info');
    }
    try {
        const schema = await loadSchemaCached(cfg.schemaFile);
        if (runId !== generateRunId) return false; // a newer run won
        const schemaStem = cfg.schemaFile.replace(/\.json$/, '');
        const data = generateDummyData(schema, cfg.numRows, cfg.submissionName,
            cfg.constraints, cfg.errorConfig, cfg.fileCount,
            cfg.allowBlankFastaHeaders, schemaStem);
        if (runId !== generateRunId) return false;
        generatedRows = data;
        generatedMeta = { tsvName: cfg.tsvName, zipName: cfg.zipName };
        hasGenerated = true;
        updateDownloadButton();
        if (window.showPreviewPanel) {
            showPreviewPanel(rowsToPreview(data), cfg.tsvName, { quiet: !fromUser });
        }
        if (fromUser) {
            log(`Schema loaded, generated ${data.length} rows across ${cfg.fileCount} FASTA file(s)`, 'success');
            log('Preview below — tweak constraints to regenerate live, then Download ZIP', 'success');
        } else {
            log(`↻ Regenerated ${data.length} rows (live)`, 'info');
        }
        return true;
    } catch (error) {
        log(`✗ Error: ${error.message}`, 'error');
        console.error(error);
        return false;
    } finally {
        if (fromUser) {
            generateBtn.disabled = false;
            generateBtn.textContent = '⚡ Generate';
        }
    }
}

async function downloadZip() {
    if (!generatedRows || !generatedMeta) {
        log('Generate data first', 'error');
        return;
    }
    const downloadBtn = document.getElementById('downloadBtn');
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Creating ZIP…';
    try {
        log('Packing TSV into ZIP...', 'info');
        const tsvContent = dataToTSV(generatedRows);
        const zip = new JSZip();
        zip.file(generatedMeta.tsvName, tsvContent);
        log('Generating FASTA files...', 'info');
        const fastaFileGroups = {};
        for (const row of generatedRows) {
            const fileName = row.fasta_file_name;
            if (fileName) {
                if (!fastaFileGroups[fileName]) fastaFileGroups[fileName] = [];
                fastaFileGroups[fileName].push(row);
            }
        }
        for (const [fileName, rows] of Object.entries(fastaFileGroups)) {
            const fastaLines = [];
            for (const row of rows) {
                const headerName = row._actualFastaHeader || row.fasta_header_name;
                fastaLines.push(`>${headerName}`);
                const sequenceLength = Math.floor(Math.random() * (100000 - 50000 + 1)) + 50000;
                const sequence = generateDNASequence(sequenceLength);
                for (let i = 0; i < sequence.length; i += 70) {
                    fastaLines.push(sequence.substring(i, i + 70));
                }
            }
            zip.file(fileName, fastaLines.join('\n'));
        }
        log(`Archive: ${generatedMeta.tsvName} + ${Object.keys(fastaFileGroups).length} FASTA file(s)`, 'info');
        const blob = await zip.generateAsync({ type: 'blob' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = generatedMeta.zipName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        log(`✓ Downloaded ${generatedMeta.zipName}`, 'success');
    } catch (error) {
        log(`✗ Error: ${error.message}`, 'error');
        console.error(error);
    } finally {
        downloadBtn.disabled = !generatedRows;
        downloadBtn.textContent = '⬇ Download ZIP';
    }
}

// live regeneration: debounce every form change after the first Generate
function scheduleRegen() {
    if (!hasGenerated) return; // wait for an explicit Generate first
    clearTimeout(autoRegenTimer);
    autoRegenTimer = setTimeout(() => { generateData(false); }, 450);
}
window.scheduleRegen = scheduleRegen;

document.getElementById('generatorForm').addEventListener('submit', async function(e) {
    e.preventDefault();
    await generateData(true);
});
document.getElementById('downloadBtn').addEventListener('click', downloadZip);
document.getElementById('generatorForm').addEventListener('change', scheduleRegen);
document.getElementById('generatorForm').addEventListener('input', scheduleRegen);
// removing a constraint row is a click, not change/input — regen only for that
document.getElementById('constraintRows').addEventListener('click', e => {
    if (e.target.closest('.c-remove')) scheduleRegen();
});

