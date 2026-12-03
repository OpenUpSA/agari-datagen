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
    // tokens: {stem} {n} {nn} {nnn} {nnnn} {isolate_id} {label} {country}
    return pattern.replace(/\{(\w+)\}/g, (m, token) => {
        if (token === 'stem') return ctx.stem || 'data';
        if (token === 'label') return ctx.label || humanLabel(field);
        if (token === 'isolate_id') return ctx.isolate_id || '';
        if (token === 'country') return ctx.country || '';
        const width = { n: 1, nn: 2, nnn: 3, nnnn: 4 }[token];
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
            const shuffled = [...items.enum].sort(() => 0.5 - Math.random());
            return shuffled.slice(0, randInt(1, Math.min(3, items.enum.length)));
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

function planRows(numRows, schema, stem, hierarchyMap) {
    // Assign every row a plan: cluster membership, geography, dates, host
    // profile, shared ids and enum preferences — a direct port of
    // generate_dummy_tsv.py::plan_rows (same realism.json rules).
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

    function pickGeo() {
        for (const strict of [true, false]) {
            for (let attempt = 0; attempt < 30; attempt++) {
                const spot = weightedChoice(hotspots);
                const country = spot.country;
                if (!country) continue;
                const candidates = provinceCandidates(country, strict);
                if (candidates === null) {
                    if (provinceEnum.length > 0) return { country, province: choice(provinceEnum) };
                    return { country, province: null };
                }
                if (candidates.length === 0) continue;
                const preferred = (spot.provinces || []).filter(p => candidates.includes(p));
                return { country, province: choice(preferred.length > 0 ? preferred : candidates) };
            }
        }
        for (const country of countryEnum) {
            const candidates = provinceCandidates(country);
            if (candidates && candidates.length > 0) return { country, province: choice(candidates) };
        }
        return {
            country: countryEnum.length > 0 ? choice(countryEnum) : null,
            province: provinceEnum.length > 0 ? choice(provinceEnum) : null,
        };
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
    function newIsolateId() {
        isolateCounter += 1;
        const template = (patterns.byField || {}).isolate_id || '{stem}-{nnnn}';
        return expandPattern(template, 'isolate_id', { stem });
    }

    function makeProfile(kind) {
        // Shared attributes of one outbreak cluster (or one sporadic row).
        const { country, province } = pickGeo();
        let city = null;
        const cityF = geoCfg.city;
        if (cityF in props && !schemaEnum(props[cityF]) && country && cities[country]) {
            city = choice(cities[country]);
        }
        const offsets = ccfg.collectionOffsetsDays || [5];
        const base = addDays(parseISODate(today), -choice(offsets));
        const window = randInt(...(ccfg.windowDays || [7, 21]));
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
            profile.ageYears = Math.min(120, Math.floor(triangular(0, 25, 90)));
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
        let travels = canTravel && Math.random() < Number(travelCfg.share ?? 0.15);
        if (!travels && histEnum !== null && noValues.length === 0 &&
                !blankAllowed(props[histF])) {
            travels = canTravel; // the schema can only say "travelled"
        }
        const destEnum = schemaEnum(props[destF]) || [];
        const depF = travelCfg.departureField;
        if (travels) {
            const foreign = destEnum.filter(c => c !== country);
            const pool = foreign.length > 0 ? foreign : countryEnum.filter(c => c !== country);
            if (pool.length > 0) out[destF] = choice(pool);
            if (depF in props) {
                const [lo, hi] = travelCfg.departureOffsetDays || [7, 90];
                out[depF] = fmtISODate(addDays(parseISODate(collection), -randInt(lo, hi)));
            }
            if (histF in props) {
                let want = (travelCfg.historyTravelValues || ['Yes'])
                    .filter(v => (histEnum || []).includes(v));
                if (want.length === 0 && histEnum) {
                    want = histEnum.filter(v => !normText(v).startsWith('no'));
                }
                if (want.length > 0) out[histF] = choice(want);
                else if (histEnum === null) out[histF] = 'Yes';
            }
        } else {
            if (histF in props) {
                if (noValues.length > 0) out[histF] = choice(noValues);
                else if (histEnum === null) out[histF] = 'No';
            }
            if (blankAllowed(props[destF])) out[destF] = '';
            else if (country && (destEnum.length === 0 || destEnum.includes(country))) {
                out[destF] = country;
            }
            if (depF in props && blankAllowed(props[depF])) out[depF] = '';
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
            if (cF in props && (isMain || mainCountry)) {
                if (isMain || Math.random() < Number(geoCfg.secondarySameCountryShare ?? 0.8)) {
                    values[cF] = mainCountry;
                } else {
                    const others = hotspots.map(h => h.country).filter(c => c !== mainCountry);
                    values[cF] = others.length > 0 ? choice(others) : mainCountry;
                }
            }
            if (pF in props && profile.province) {
                if (isMain || values[cF] === mainCountry) {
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

        return { values, collection, prefers, pairParents, ctx };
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

    // Cluster-aware row plans (realism.json) — same engine as the CLI
    const plans = planRows(numRows, schema, schemaStem, countryToProvincesMap || {});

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
            const constraint = constraints[propName];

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
                    row[req] = generateDummyValue(req, properties[req], plan, constraints[req], true);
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

function syncConstraintRow(row) {
    // Rebuild the operator + value controls for the row's selected field,
    // preserving the previous value when it still makes sense.
    const fieldSel = row.querySelector('.c-field');
    const opSel = row.querySelector('.c-op');
    const valueHost = row.querySelector('.c-value');
    const prop = schemaProperties[fieldSel.value];
    const previousValue = (valueHost.querySelector('.c-value-input') || {}).value || '';

    if (!prop) {
        opSel.innerHTML = '<option>=</option>';
        opSel.disabled = true;
        valueHost.innerHTML = '';
        return;
    }

    const kind = constraintFieldKind(fieldSel.value, prop);
    const ops = kind === 'number' ? ['=', '<', '>'] : ['='];
    const previousOp = opSel.value;
    opSel.innerHTML = ops.map(o =>
        `<option value="${o}">${o === '<' ? '&lt;' : o === '>' ? '&gt;' : '='}</option>`).join('');
    opSel.disabled = ops.length === 1;
    if (ops.includes(previousOp)) opSel.value = previousOp;

    let input;
    if (kind === 'enum') {
        input = document.createElement('select');
        input.innerHTML = schemaEnum(prop).map(v =>
            `<option value="${escapeHtml(String(v))}">${escapeHtml(String(v))}</option>`).join('');
        if (previousValue && [...input.options].some(o => o.value === previousValue)) {
            input.value = previousValue;
        }
    } else if (kind === 'number') {
        input = document.createElement('input');
        input.type = 'number';
        // limits may sit on a oneOf branch rather than the property itself
        const solid = (prop.oneOf || []).find(b => !(b.type === 'string' && b.maxLength === 0)) || prop;
        if (solid.minimum !== undefined) input.min = solid.minimum;
        if (solid.maximum !== undefined) input.max = solid.maximum;
        input.placeholder = 'number';
        input.value = previousValue;
    } else if (kind === 'date') {
        input = document.createElement('input');
        input.type = 'date';
        if (/^\d{4}-\d{2}-\d{2}$/.test(previousValue)) input.value = previousValue;
    } else {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'value';
        input.value = previousValue;
    }
    input.className = 'c-value-input';
    valueHost.innerHTML = '';
    valueHost.appendChild(input);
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
    // Same object shape parseConstraints() produced. Repeating a field with
    // '=' collects an array (the generator picks one at random).
    const constraints = {};
    const equalsSeen = new Set();
    document.querySelectorAll('#constraintRows .constraint-row').forEach(row => {
        const field = row.querySelector('.c-field').value;
        const op = row.querySelector('.c-op').value;
        const input = row.querySelector('.c-value-input');
        if (!field || !input || input.value === '' || input.value === undefined) return;
        if (op === '=') {
            const value = input.type === 'number' ? Number(input.value) : input.value;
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

document.getElementById('generatorForm').addEventListener('submit', async function(e) {
    e.preventDefault();
    clearLog();
    const generateBtn = document.getElementById('generateBtn');
    generateBtn.disabled = true;
    generateBtn.textContent = 'Generating...';
    
    try {
        const submissionName = document.getElementById('submissionName').value.trim();
        const schemaFile = document.getElementById('schemaFile').value;
        const numRows = parseInt(document.getElementById('numRows').value);
        const fileCount = parseInt(document.getElementById('fileCount').value);
        const zipName = document.getElementById('zipName').value;
        const addErrors = document.getElementById('addErrors').checked;
        const allowBlankFastaHeaders = document.getElementById('allowBlankFastaHeaders').checked;
        
        const constraints = readConstraintRows();
        if (Object.keys(constraints).length > 0) {
            log(`Applied constraints to ${Object.keys(constraints).length} field(s)`, 'info');
        }
        
        if (allowBlankFastaHeaders) {
            log('Blank fasta_header_name values enabled (all rows)', 'info');
        }
        
        const errorConfig = { enabled: addErrors, rate: addErrors ? parseInt(document.getElementById('errorRate').value) : 0, types: [] };
        if (addErrors) {
            if (document.getElementById('errorMissing').checked) errorConfig.types.push('missing');
            if (document.getElementById('errorInvalidDate').checked) errorConfig.types.push('invalidDate');
            if (document.getElementById('errorOutOfRange').checked) errorConfig.types.push('outOfRange');
            if (document.getElementById('errorInvalidEnum').checked) errorConfig.types.push('invalidEnum');
            if (document.getElementById('errorWrongType').checked) errorConfig.types.push('wrongType');
            log(`Error injection enabled: ${errorConfig.rate}% of rows`, 'info');
        }
        
        const tsvName = `${submissionName.replace(/\s+/g, '_').toLowerCase()}.tsv`;
        
        log('Loading JSON schema...');
        const schemaResponse = await fetch(`/api/schema/${schemaFile}`);
        const schema = await schemaResponse.json();
        log('Schema loaded successfully', 'success');
        
        log(`Generating ${numRows} rows across ${fileCount} FASTA file(s)...`);
        const schemaStem = schemaFile.replace(/\.json$/, '');
        const data = generateDummyData(schema, numRows, submissionName, constraints, errorConfig, fileCount, allowBlankFastaHeaders, schemaStem);
        log('Data generated successfully', 'success');
        
        log('Converting to TSV format...');
        const tsvContent = dataToTSV(data);
        
        log('Creating ZIP archive...');
        const zip = new JSZip();
        zip.file(tsvName, tsvContent);
        log(`Added ${tsvName} to archive`);
        
        // Group rows by FASTA file
        log('Generating FASTA files...');
        const fastaFileGroups = {};
        for (const row of data) {
            const fileName = row.fasta_file_name;
            if (fileName) {
                if (!fastaFileGroups[fileName]) {
                    fastaFileGroups[fileName] = [];
                }
                fastaFileGroups[fileName].push(row);
            }
        }
        
        // Generate each FASTA file
        for (const [fileName, rows] of Object.entries(fastaFileGroups)) {
            const fastaLines = [];
            for (const row of rows) {
                // Add header line - use actual header if stored, otherwise use fasta_header_name field
                const headerName = row._actualFastaHeader || row.fasta_header_name;
                fastaLines.push(`>${headerName}`);
                // Generate random DNA sequence (50-100KB per sequence, typical for genomic data)
                const sequenceLength = Math.floor(Math.random() * (100000 - 50000 + 1)) + 50000;
                const sequence = generateDNASequence(sequenceLength);
                // Wrap at 70 characters per line (standard FASTA format)
                for (let i = 0; i < sequence.length; i += 70) {
                    fastaLines.push(sequence.substring(i, i + 70));
                }
            }
            zip.file(fileName, fastaLines.join('\n'));
            log(`  Added ${fileName} (${rows.length} sequences)`);
        }
        log(`Added ${Object.keys(fastaFileGroups).length} FASTA file(s) to archive`, 'success');
        
        log('Generating ZIP file...');
        const blob = await zip.generateAsync({type: 'blob'});
        
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = zipName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        
        log(`✓ Successfully created ${zipName}`, 'success');
        log(`Archive contains: 1 TSV file and ${Object.keys(fastaFileGroups).length} FASTA file(s)`, 'success');
    } catch (error) {
        log(`✗ Error: ${error.message}`, 'error');
        console.error(error);
    } finally {
        generateBtn.disabled = false;
        generateBtn.textContent = 'Generate & Download';
    }
});
