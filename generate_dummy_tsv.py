#!/usr/bin/env python3
"""
Script to generate dummy TSV data based on a JSON schema and create a zip archive
containing the TSV and relevant FASTA files with random names and headers.
"""

import json
import csv
import random
import re
import string
import unicodedata
from datetime import datetime, date, timedelta
import argparse
import ast
import zipfile
import os
import tempfile
import glob
import shutil


def generate_random_string(length=20):
    """Generate a random string."""
    return ''.join(random.choices(string.ascii_letters + string.digits, k=length))


def generate_random_filename(extension='.fasta'):
    """Generate a random filename."""
    return generate_random_string(12) + extension


def create_randomized_fasta_files(source_dir='fastas'):
    """
    Create randomized copies of FASTA files in a temporary directory.
    Returns: (temp_dir, file_mapping_list)
    """
    # Find all FASTA files in source directory
    fasta_pattern = os.path.join(source_dir, '*.fasta')
    fa_pattern = os.path.join(source_dir, '*.fa')
    fasta_files = glob.glob(fasta_pattern) + glob.glob(fa_pattern)
    fasta_files.sort()
    
    if not fasta_files:
        print(f"No FASTA files found in {source_dir} directory.")
        return None, []
    
    print(f"Found {len(fasta_files)} FASTA file(s) in {source_dir}")
    
    # Create temporary working directory
    temp_dir = tempfile.mkdtemp(prefix='fasta_work_')
    print(f"Created temporary working directory: {temp_dir}")
    
    file_mapping = []  # Keep track of old name -> new name mapping
    
    # Process each FASTA file
    for original_file in fasta_files:
        original_filename = os.path.basename(original_file)
        new_filename = generate_random_filename()
        new_filepath = os.path.join(temp_dir, new_filename)
        
        print(f"Processing: {original_filename} -> {new_filename}")
        file_mapping.append((original_filename, new_filename))
        
        try:
            # Read original file and modify headers
            with open(original_file, 'r') as f:
                lines = f.readlines()
            
            # Process lines and replace headers with readable ids
            modified_lines = []
            for line in lines:
                if line.startswith('>'):
                    # Short SEQ-xxxx id: unique, readable, free-text-lint clean
                    new_header = f">SEQ-{generate_random_string(8)}\n"
                    modified_lines.append(new_header)
                else:
                    modified_lines.append(line)
            
            # Write to new file in temp directory
            with open(new_filepath, 'w') as f:
                f.writelines(modified_lines)
            
        except Exception as e:
            print(f"Error processing {original_filename}: {e}")
    
    return temp_dir, file_mapping


def extract_headers_from_temp_dir(temp_dir, file_mapping):
    """Extract headers from files in temporary directory."""
    fasta_list = []
    
    for original_name, new_name in file_mapping:
        temp_file_path = os.path.join(temp_dir, new_name)
        
        try:
            with open(temp_file_path, 'r') as f:
                for line in f:
                    line = line.strip()
                    if line.startswith('>'):
                        # Remove the '>' character and get the header
                        header = line[1:]
                        # Add to list using the new filename
                        fasta_list.append((new_name, header))
        except Exception as e:
            print(f"Error extracting from {new_name}: {e}")
    
    return fasta_list


def load_fasta_list(fasta_file):
    """Load list of (fasta_file, header) tuples from file."""
    fasta_list = []
    with open(fasta_file, 'r') as f:
        for line in f:
            line = line.strip()
            if line:
                # Parse the tuple string
                try:
                    fasta_tuple = ast.literal_eval(line)
                    if isinstance(fasta_tuple, tuple) and len(fasta_tuple) == 2:
                        fasta_list.append(fasta_tuple)
                except:
                    continue
    return fasta_list


def generate_random_number(min_val=1, max_val=100):
    """Generate a random number."""
    return random.randint(min_val, max_val)


def load_country_provinces_mapping(hierarchy_file='africa_hierarchical_enriched.json'):
    """Load the country-to-provinces mapping from hierarchical JSON."""
    try:
        with open(hierarchy_file, 'r') as f:
            data = json.load(f)
        
        mapping = {}
        
        def traverse_hierarchy(node):
            """Recursively traverse hierarchy to build country -> provinces mapping."""
            if node.get('type') == 'country' and 'children' in node:
                country_name = node['name']
                mapping[country_name] = []
                
                # Collect all provinces/states under this country
                for child in node['children']:
                    child_type = child.get('type', '')
                    if child_type in ['province', 'state', 'region']:
                        mapping[country_name].append(child['name'])
            
            # Recursively traverse children
            if 'children' in node:
                for child in node['children']:
                    traverse_hierarchy(child)
        
        traverse_hierarchy(data)
        print(f"Loaded country-to-provinces mapping: {len(mapping)} countries")
        return mapping
    except Exception as e:
        print(f"Warning: Failed to load country-provinces mapping: {e}")
        return {}


def generate_random_date():
    """Generate a random date within the last year."""
    days_back = random.randint(0, 365)
    date = datetime.now() - timedelta(days=days_back)
    return date.strftime('%Y-%m-%d')


# ---------------------------------------------------------------------------
# Realism rules — driven by realism.json / cities.json, shared with app.js
# and lint_tsv.py (the linter re-checks every rule below).
# ---------------------------------------------------------------------------

SENTINELS = {
    'missing', 'not collected', 'not provided', 'not applicable', 'restricted access',
}


def load_realism(path='realism.json'):
    """Load the shared realism rules ({} when the file is missing)."""
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def load_cities(path='cities.json'):
    """Load the curated city lists ({} when the file is missing)."""
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f).get('cities', {})
    except (OSError, ValueError):
        return {}


def schema_enum(prop):
    """Enum a property constrains to — top level or inside oneOf/anyOf."""
    if not isinstance(prop, dict):
        return None
    if prop.get('enum'):
        return list(prop['enum'])
    for branch in (*prop.get('oneOf', []), *prop.get('anyOf', [])):
        if isinstance(branch, dict) and branch.get('enum'):
            return list(branch['enum'])
    return None


def norm_text(value):
    """Accent-stripped lowercase form — mirrors lint_tsv.norm."""
    text = unicodedata.normalize('NFKD', str(value))
    text = ''.join(c for c in text if not unicodedata.combining(c))
    return re.sub(r'\s+', ' ', text).strip().lower()


def is_sentinel(value):
    return isinstance(value, str) and norm_text(value) in SENTINELS


def lenient_province_match(province, candidates):
    """Enum value extends a hierarchy name (e.g. 'Adrar DZA' vs 'Adrar').
    One direction only: the reverse made 'Kita' (Mali) match Uganda's 'Kitgum'."""
    if province in candidates:
        return True
    p = norm_text(province)
    return any(p.startswith(norm_text(c)) for c in candidates)


def is_date_prop(field, prop):
    if not isinstance(prop, dict):
        return False
    return (
        field.endswith('_date')
        or prop.get('format') == 'date'
        or str(prop.get('pattern', '')).startswith('^\\d{4}')
    )


def blank_allowed(prop):
    """True when the schema lets this field be empty (oneOf has a blank branch)."""
    if not isinstance(prop, dict):
        return False
    for branch in prop.get('oneOf') or []:
        if branch.get('type') == 'string' and branch.get('maxLength') == 0:
            return True
        if branch.get('type') == 'null':
            return True
        if '' in (branch.get('enum') or []):
            return True
    if prop.get('type') == 'string' and prop.get('maxLength') == 0:
        return True
    return False


def weighted_choice(items, weight_key='weight'):
    weights = [max(float(i.get(weight_key, 1) or 1), 0.01) for i in items]
    return random.choices(items, weights=weights, k=1)[0]


def human_label(field):
    return field.replace('_', ' ').capitalize()


def expand_pattern(pattern, field, ctx):
    """Expand textPatterns tokens: {stem} {n}{nn}{nnn}... (any run of n ->
    that many random digits) {isolate_id} {label} {country}."""
    def repl(match):
        token = match.group(1)
        if token == 'stem':
            return ctx.get('stem', 'data')
        if token == 'label':
            return ctx.get('label') or human_label(field)
        if token == 'isolate_id':
            return ctx.get('isolate_id', '')
        if token == 'country':
            return ctx.get('country', '')
        width = len(token) if re.fullmatch(r'n+', token) else None
        if width is not None:
            return f"{random.randint(0, 10 ** width - 1):0{width}d}"
        return match.group(0)
    return re.sub(r'\{(\w+)\}', repl, pattern)


def pick_text(field, realism, ctx):
    """Free-text value from realism.textPatterns — never random noise."""
    patterns = realism.get('textPatterns', {})
    template = (patterns.get('byField') or {}).get(field)
    if template:
        if template == '@city':
            if ctx.get('city'):
                return ctx['city']
            template = patterns.get('default', '{label} {nnn}')
        return expand_pattern(template, field, ctx)
    for rule in patterns.get('bySuffix', []):
        if field.endswith(rule['suffix']):
            return expand_pattern(rule['pattern'], field, ctx)
    return expand_pattern(patterns.get('default', '{label} {nnn}'), field, ctx)


def pick_enum(prop, prefer=None, other_share=0.0, other_value='Other'):
    """Schema-valid enum value: optional 'Other' roll, preferred values,
    then a non-sentinel value 90% of the time."""
    enum = schema_enum(prop)
    if not enum:
        return None
    if other_share and other_value in enum and random.random() < other_share:
        return other_value
    if prefer:
        matches = [v for v in prefer if v in enum]
        if matches:
            return random.choice(matches)
    real = [v for v in enum if not is_sentinel(v)]
    sentinels = [v for v in enum if is_sentinel(v)]
    if real and (not sentinels or random.random() < 0.9):
        return random.choice(real)
    if sentinels:
        return random.choice(sentinels)
    return random.choice(enum)


def pick_collector(prop, country):
    """Collector naming the row's country when the enum is country-tagged
    (same contract as agari-platform seed_uat_data._enum_pick)."""
    enum = schema_enum(prop)
    if not enum:
        return None
    if country:
        tagged = [v for v in enum if norm_text(country) in norm_text(v)]
        if tagged:
            return random.choice(tagged)
    untagged = [v for v in enum if '(' not in v]
    if untagged:
        return random.choice(untagged)
    return random.choice(enum)


def generate_dummy_value(field, prop_details, plan=None, realism=None, ctx=None,
                         force_nonblank=False):
    """Schema-valid value for one field the planner does not own.

    Applies realism preferences (pathogen constants), oneOf branch weighting
    (blank branch ~10% unless the field is required), textPatterns for free
    text and plausible numbers. Dates come from the row plan.
    """
    plan = plan or {}
    realism = realism or {}
    ctx = ctx or {}
    prefers = plan.get('prefers', {})
    pair_parents = plan.get('pair_parents', set())
    other_value = realism.get('fieldPairOtherValue', 'Other')

    if isinstance(prop_details, dict) and 'oneOf' in prop_details:
        branches = prop_details['oneOf']
        blank_branches = [
            b for b in branches
            if (b.get('type') == 'string' and b.get('maxLength') == 0)
            or b.get('type') == 'null'
            or '' in (b.get('enum') or [])
        ]
        solid = [b for b in branches if b not in blank_branches] or branches
        if blank_branches and not force_nonblank and random.random() < 0.1:
            return ''
        branch = solid[0] if (force_nonblank or random.random() < 0.85) else random.choice(solid)
        return generate_dummy_value(field, branch, plan, realism, ctx, force_nonblank)

    prop_type = prop_details.get('type', 'string') if isinstance(prop_details, dict) else 'string'

    if isinstance(prop_details, dict) and prop_details.get('enum'):
        other_share = 0.08 if field in pair_parents else 0.0
        return pick_enum(prop_details, prefer=prefers.get(field),
                         other_share=other_share, other_value=other_value)

    if prop_type == 'array':
        items = prop_details.get('items', {}) or {}
        if items.get('enum'):
            # Some schemas list a value twice; the platform rejects a list
            # that repeats one, so sample from the distinct values.
            options = list(dict.fromkeys(items['enum']))
            k = random.randint(1, min(3, len(options)))
            return random.sample(options, k)
        return [pick_text(field, realism, ctx) for _ in range(random.randint(1, 3))]

    if prop_type == 'string':
        if is_date_prop(field, prop_details):
            return plan.get('collection') or generate_random_date()
        return pick_text(field, realism, ctx)

    if prop_type in ('number', 'integer'):
        max_val = prop_details.get('maximum', 100)
        min_val = prop_details.get('minimum', 1)
        if prop_type == 'number':
            # square-root skew: epidemiological numbers sit near the low end
            value = min_val + (max_val - min_val) * (random.random() ** 2)
            return round(value, 2)
        return random.randint(int(min_val), int(max_val))

    return pick_text(field, realism, ctx)


# ---------------------------------------------------------------------------
# Row planner — clusters, geography, dates, host profiles (realism.json)
# ---------------------------------------------------------------------------

def derive_dates(collection, props, date_cfg, today):
    """All date fields for one row, anchored on the collection date."""
    out = {}
    anchor_field = date_cfg.get('anchor', 'sample_collection_date')
    if anchor_field in props:
        out[anchor_field] = collection.isoformat()
    for field, (lo, hi) in (date_cfg.get('before') or {}).items():
        if field in props:
            out[field] = (collection - timedelta(days=random.randint(lo, hi))).isoformat()
    for field, (lo, hi) in (date_cfg.get('after') or {}).items():
        if field in props:
            day = collection + timedelta(days=random.randint(lo, hi))
            if day > today:
                day = today  # nothing lands in the future
            out[field] = day.isoformat()
    for field, prop in props.items():
        if field not in out and is_date_prop(field, prop):
            out[field] = collection.isoformat()
    return out


def plan_rows(num_rows, schema, realism, cities, country_provinces_map, stem):
    """Assign every row a plan: cluster membership, geography, dates, host
    profile, shared ids and enum preferences.

    Returns a shuffled list of plan dicts; each plan carries:
      values       -- field -> value for every field the planner owns
      collection   -- the row's sample_collection_date (ISO str)
      prefers      -- field -> preferred enum values (pathogen constants)
      pair_parents -- field-pairs parents (for the 'Other' roll)
      ctx          -- textPatterns tokens (stem, isolate_id, country, city)
    """
    props = schema.get('properties', {}) or {}
    required = schema.get('required', []) or []
    ccfg = realism.get('cluster', {})
    date_cfg = realism.get('dateRules', {})
    geo_cfg = realism.get('geo', {})
    travel_cfg = realism.get('travelRules', {})
    health_cfg = realism.get('health', {})
    vacc_cfg = realism.get('vaccination', {})
    pairs = realism.get('fieldPairs', {}) or {}
    pair_parents = set(pairs.values())
    path_cfg = realism.get('pathogens', {}).get(stem, {})
    patterns = realism.get('textPatterns', {}) or {}
    today = date.today()

    country_enum = schema_enum(props.get('geo_loc_name_country', {})) or []
    province_enum = schema_enum(props.get('geo_loc_name_state_province_territory', {})) or []

    def as_list(value):
        if value is None:
            return []
        return list(value) if isinstance(value, (list, tuple)) else [value]

    # Hotspots restricted to the schema's country enum.
    hotspots = [h for h in realism.get('hotspots', [])
                if not country_enum or h['country'] in country_enum]
    if not hotspots:
        hotspots = ([{'country': c, 'weight': 1, 'provinces': []} for c in country_enum]
                    or [{'country': None, 'weight': 1, 'provinces': []}])

    def province_candidates(country, strict=True):
        """Schema provinces for this country: exact hierarchy members first
        (what the integration test and lint both accept), falling back to the
        suffix-tolerant match. None when the hierarchy says nothing."""
        known = (country_provinces_map or {}).get(country)
        if not known:
            return None
        if province_enum:
            if strict:
                return [p for p in province_enum if p in known]
            return [p for p in province_enum if lenient_province_match(p, known)]
        return list(known)

    def pick_geo():
        for strict in (True, False):
            for _ in range(30):
                spot = weighted_choice(hotspots)
                country = spot.get('country')
                if not country:
                    continue
                candidates = province_candidates(country, strict=strict)
                if candidates is None:
                    if province_enum:
                        return country, random.choice(province_enum)
                    return country, None
                if not candidates:
                    continue
                preferred = [p for p in (spot.get('provinces') or []) if p in candidates]
                return country, random.choice(preferred or candidates)
        for country in country_enum:
            candidates = province_candidates(country)
            if candidates:
                return country, random.choice(candidates)
        country = random.choice(country_enum) if country_enum else None
        province = random.choice(province_enum) if province_enum else None
        return country, province

    # Pathogen-level enum preferences (validated against the schema below).
    prefers = {}

    def prefer(field, values):
        if field in props:
            keeps = [v for v in as_list(values) if v]
            if keeps:
                prefers[field] = keeps

    prefer('organism', path_cfg.get('organism'))
    prefer('host_disease', path_cfg.get('hostDisease'))
    prefer('host_scientific_name', path_cfg.get('hostScientificName'))
    prefer('second_host_scientific_name', path_cfg.get('secondHostScientificName'))
    prefer('biospecimen', path_cfg.get('biospecimen'))
    prefer('sequencing_instrument', path_cfg.get('sequencingInstrument'))
    if 'specimen_source_material_category' in props:
        enum = schema_enum(props['specimen_source_material_category']) or []
        human = [v for v in enum if 'human' in norm_text(v)]
        prefers['specimen_source_material_category'] = (
            as_list(path_cfg.get('specimenSource')) + human)
    purpose_f = 'purpose_of_sampling'
    purpose_prefs = [p for p in as_list(path_cfg.get('purposeOfSampling'))
                     if p in (schema_enum(props.get(purpose_f, {})) or [])]
    if purpose_prefs:
        prefers[purpose_f] = purpose_prefs

    # ---- cluster sizes ---------------------------------------------------
    share = float(ccfg.get('share', 0.6))
    size_min = int(ccfg.get('sizeMin', 8))
    size_max = int(ccfg.get('sizeMax', 25))
    target = int(round(num_rows * share))
    sizes = []
    remaining = target
    while remaining >= 4:
        size = random.randint(size_min, size_max)
        if remaining - size < 4:
            size = remaining
        if size < 4:
            break
        sizes.append(size)
        remaining -= size
    if not sizes and 2 <= target <= size_max:
        sizes = [target]

    study_id = None
    if 'study_id' in props:
        study_id = expand_pattern(
            (patterns.get('byField') or {}).get('study_id', 'STUDY-{stem}-{nn}'),
            'study_id', {'stem': stem},
        )

    isolate_counter = {'n': 0}
    used_isolate_ids = set()

    def new_isolate_id():
        """A fresh id: the platform rejects a TSV that repeats one. Random
        draws are retried, and once the pattern's number space is crowded
        the row counter is appended."""
        isolate_counter['n'] += 1
        template = (patterns.get('byField') or {}).get('isolate_id', '{stem}-{nnnn}')
        for _ in range(50):
            candidate = expand_pattern(template, 'isolate_id', {'stem': stem})
            if candidate not in used_isolate_ids:
                break
        else:
            candidate = f"{candidate}-{isolate_counter['n']}"
        used_isolate_ids.add(candidate)
        return candidate

    def make_profile(kind):
        """Shared attributes of one outbreak cluster (or one sporadic row)."""
        country, province = pick_geo()
        city = None
        city_f = geo_cfg.get('city')
        if city_f in props and not schema_enum(props[city_f]) and country in cities:
            city = random.choice(cities[country])
        base = today - timedelta(days=random.choice(ccfg.get('collectionOffsetsDays', [5])))
        window = random.randint(*ccfg.get('windowDays', [7, 21]))
        profile = {'kind': kind, 'country': country, 'province': province,
                   'city': city, 'base': base, 'window': window, 'ids': {}}

        if kind == 'cluster':
            ctx0 = {'stem': stem, 'country': country, 'city': city or '', 'isolate_id': ''}
            for id_field in ('case_id', 'case_identifier', 'outbreak_id',
                             'host_subject_id', 'second_host_subject_id'):
                if id_field in props:
                    template = (patterns.get('byField') or {}).get(id_field)
                    if template:
                        profile['ids'][id_field] = expand_pattern(template, id_field, ctx0)

        # host profile
        if any(r.get('age') in props for r in realism.get('ageRules', [])):
            profile['age_years'] = min(120, int(random.triangular(0, 90, 25)))
        for sex_f in ('host_sex', 'subject_sex', 'host_gender'):
            if sex_f in props:
                profile['sex'] = pick_enum(props[sex_f], prefer=['Female', 'Male'])
                break

        collector_f = geo_cfg.get('collector')
        if collector_f in props and country:
            profile['collector'] = pick_collector(props[collector_f], country)

        # lineage / typing — shared inside a cluster (typing-group clustering)
        lineage_field = path_cfg.get('lineageField')
        if lineage_field in props and path_cfg.get('lineages'):
            enum = schema_enum(props[lineage_field])
            hits = ([v for v in path_cfg['lineages'] if v in enum] if enum
                    else list(path_cfg['lineages']))
            if hits:
                profile['lineage_field'] = lineage_field
                profile['lineage'] = random.choice(hits)
        typing = {}
        for f, vals in (path_cfg.get('typing') or {}).items():
            if f not in props or not vals:
                continue
            enum = schema_enum(props[f])
            if enum:
                hits = [v for v in vals if v in enum]
                if hits:
                    typing[f] = random.choice(hits)
            else:
                typing[f] = random.choice(vals)
        profile['typing'] = typing

        # clinical picture (shared within a cluster)
        state_f = health_cfg.get('state')
        onset_f = health_cfg.get('onset')
        if state_f in props:
            enum = schema_enum(props[state_f]) or []
            by_state = {k: v for k, v in (health_cfg.get('byState') or {}).items()
                        if k in enum}
            needs_onset = (bool(onset_f) and
                           (onset_f in required or
                            not blank_allowed(props.get(onset_f, {}))))
            if needs_onset:
                by_state = {k: v for k, v in by_state.items() if v.get('onset')}
            missing = [m for m in health_cfg.get('missingValues', []) if m in enum]
            if missing and random.random() < float(health_cfg.get('missingShare', 0.05)):
                profile['health'] = (random.choice(missing), None)
            elif by_state:
                keys = list(by_state)
                weights = [max(float(by_state[k].get('share', 0.25)), 0.01) for k in keys]
                state = random.choices(keys, weights=weights, k=1)[0]
                profile['health'] = (state, by_state[state])

        status_f = vacc_cfg.get('status')
        if status_f in props:
            enum = schema_enum(props[status_f]) or []
            by_status = {k: v for k, v in (vacc_cfg.get('byStatus') or {}).items()
                         if k in enum}
            date_f = vacc_cfg.get('date')
            if (date_f in props and by_status
                    and not blank_allowed(props.get(date_f, {}))):
                # schema forces a dose date: only statuses that supply one
                by_status = {k: v for k, v in by_status.items()
                             if v.get('dateOffsetDays')}
                if by_status:
                    prefers[status_f] = list(by_status)
            missing = [m for m in vacc_cfg.get('missingValues', []) if m in enum]
            if missing and random.random() < float(vacc_cfg.get('missingShare', 0.1)):
                profile['vaccination'] = (random.choice(missing), None)
            elif by_status:
                keys = list(by_status)
                weights = [max(float(by_status[k].get('share', 0.33)), 0.01) for k in keys]
                status = random.choices(keys, weights=weights, k=1)[0]
                profile['vaccination'] = (status, by_status[status])

        if kind == 'cluster' and purpose_prefs:
            outbreak = [p for p in purpose_prefs if 'outbreak' in norm_text(p)]
            if outbreak and random.random() < float(ccfg.get('outbreakPurposeShare', 0.7)):
                profile['purpose'] = outbreak[0]

        return profile

    def travel_values(collection, country):
        dest_f = travel_cfg.get('destinationField')
        if dest_f not in props:
            return {}
        out = {}
        hist_f = travel_cfg.get('historyField')
        hist_enum = schema_enum(props[hist_f]) if hist_f in props else None
        no_values = [v for v in (hist_enum or []) if norm_text(v).startswith('no')]
        can_travel = (hist_enum is None or
                      any(not norm_text(v).startswith('no') for v in hist_enum))
        travels = can_travel and random.random() < float(travel_cfg.get('share', 0.15))
        if (not travels and hist_enum is not None and not no_values
                and not blank_allowed(props[hist_f])):
            travels = can_travel  # the schema can only say "travelled"
        dest_enum = schema_enum(props[dest_f]) or []
        dep_f = travel_cfg.get('departureField')
        if travels:
            pool = ([c for c in dest_enum if c != country]
                    or [c for c in country_enum if c != country])
            dest = random.choice(pool) if pool else None
            if dest:
                out[dest_f] = dest
            if dep_f in props:
                lo, hi = travel_cfg.get('departureOffsetDays', [7, 90])
                out[dep_f] = (collection - timedelta(days=random.randint(lo, hi))).isoformat()
            if hist_f in props:
                want = [v for v in travel_cfg.get('historyTravelValues', ['Yes'])
                        if v in (hist_enum or [])]
                if not want and hist_enum:
                    want = [v for v in hist_enum
                            if not norm_text(v).startswith('no')]
                if want:
                    out[hist_f] = random.choice(want)
                elif hist_enum is None:
                    out[hist_f] = 'Yes'
        else:
            if hist_f in props:
                if no_values:
                    out[hist_f] = random.choice(no_values)
                elif hist_enum is None:
                    out[hist_f] = 'No'
            if blank_allowed(props[dest_f]):
                out[dest_f] = ''
            elif country and (not dest_enum or country in dest_enum):
                out[dest_f] = country
            if dep_f in props and blank_allowed(props[dep_f]):
                out[dep_f] = ''
        return out

    def build_plan(profile):
        collection = profile['base']
        if profile['kind'] == 'cluster':
            collection = profile['base'] + timedelta(days=random.randint(0, profile['window']))
        if collection > today:
            collection = today

        isolate_id = new_isolate_id()
        ctx = {'stem': stem, 'isolate_id': isolate_id,
               'country': profile['country'], 'city': profile.get('city') or ''}
        values = {}
        if 'isolate_id' in props:
            values['isolate_id'] = isolate_id
        if study_id is not None:
            values['study_id'] = study_id
        values.update(profile['ids'])

        # geography — each country/province group independent (the old single
        # rowContext.country bug is gone)
        main_country = profile['country']
        for group in geo_cfg.get('groups', []):
            c_f, p_f = group.get('country'), group.get('province')
            is_main = c_f == 'geo_loc_name_country'
            if c_f in props and (is_main or main_country):
                if is_main or random.random() < float(geo_cfg.get('secondarySameCountryShare', 0.8)):
                    values[c_f] = main_country
                else:
                    others = [h['country'] for h in hotspots if h['country'] != main_country]
                    values[c_f] = random.choice(others) if others else main_country
            if p_f in props and profile.get('province'):
                if is_main or values.get(c_f) == main_country:
                    values[p_f] = profile['province']
                else:
                    candidates = province_candidates(values.get(c_f))
                    if candidates:
                        values[p_f] = random.choice(candidates)
                    elif province_enum:
                        values[p_f] = random.choice(province_enum)
        city_f = geo_cfg.get('city')
        if city_f in props and profile.get('city') and not schema_enum(props[city_f]):
            values[city_f] = profile['city']

        # dates — everything derived from this row's collection date
        values.update(derive_dates(collection, props, date_cfg, today))

        # clinical picture
        health = profile.get('health')
        state_f = health_cfg.get('state')
        onset_f = health_cfg.get('onset')
        if health:
            state, spec = health
            if state_f in props:
                values[state_f] = state
            if onset_f in props:
                if spec and spec.get('onset'):
                    lo, hi = spec['onset']
                    g_lo, g_hi = (date_cfg.get('before') or {}).get(onset_f, (lo, hi))
                    lo, hi = max(lo, g_lo), min(hi, g_hi)
                    if lo > hi:
                        lo, hi = g_lo, g_hi
                    values[onset_f] = (
                        collection - timedelta(days=random.randint(lo, hi))).isoformat()
                else:
                    values[onset_f] = ''
            for out_f in health_cfg.get('outcomes', []):
                if out_f not in props:
                    continue
                enum = schema_enum(props[out_f]) or []
                if spec:
                    choices = [v for v in spec.get('outcome', []) if v in enum]
                else:
                    choices = []
                if not choices:
                    # never contradict the state with an outcome choice
                    avoid = ({'deceased'} if norm_text(state) != 'deceased'
                             else set())
                    choices = [v for v in enum
                               if not is_sentinel(v) and norm_text(v) not in avoid]
                if choices:
                    values[out_f] = random.choice(choices)
        elif state_f in props:
            # schema wording outside byState: keep onset consistent anyway
            state = pick_enum(props[state_f])
            values[state_f] = state
            if onset_f in props:
                if norm_text(state) in ('symptomatic', 'deceased'):
                    lo, hi = (date_cfg.get('before') or {}).get(onset_f, (1, 14))
                    values[onset_f] = (
                        collection - timedelta(days=random.randint(lo, hi))).isoformat()
                else:
                    values[onset_f] = ''
            for out_f in health_cfg.get('outcomes', []):
                if out_f not in props:
                    continue
                enum = schema_enum(props[out_f]) or []
                avoid = ({'deceased'} if norm_text(state) != 'deceased' else set())
                choices = [v for v in enum
                           if not is_sentinel(v) and norm_text(v) not in avoid]
                if choices:
                    values[out_f] = random.choice(choices)

        # vaccination — status <-> doses <-> last-dose date agree
        vaccination = profile.get('vaccination')
        if vaccination:
            status, spec = vaccination
            status_f = vacc_cfg.get('status')
            doses_f = vacc_cfg.get('doses')
            date_f = vacc_cfg.get('date')
            if status_f in props:
                values[status_f] = status
            if spec:
                if doses_f in props:
                    want = spec.get('doses', [0, 0])
                    lo, hi = want[0], want[-1]  # [1] and [2, 3] both valid
                    dose = random.randint(lo, hi)
                    prop = props[doses_f]
                    if 'maximum' in prop:
                        dose = min(dose, prop['maximum'])
                    if 'minimum' in prop:
                        dose = max(dose, prop['minimum'])
                    values[doses_f] = dose
                if date_f in props:
                    if spec.get('dateOffsetDays'):
                        lo, hi = spec['dateOffsetDays']
                        values[date_f] = (
                            collection - timedelta(days=random.randint(lo, hi))).isoformat()
                    elif blank_allowed(props[date_f]):
                        values[date_f] = ''
            else:
                if doses_f in props and blank_allowed(props[doses_f]):
                    values[doses_f] = ''
                if date_f in props and blank_allowed(props[date_f]):
                    values[date_f] = ''

        # travel
        values.update(travel_values(collection, profile['country']))

        # age / unit / bin — bin derived from the age (see realism.json)
        for rule in realism.get('ageRules', []):
            age_f = rule.get('age')
            if age_f not in props or 'age_years' not in profile:
                continue
            years = profile['age_years']
            unit_f, bin_f = rule.get('unit'), rule.get('bin')
            unit_enum = schema_enum(props[unit_f]) if unit_f in props else None
            months = [v for v in (unit_enum or []) if norm_text(v).startswith('month')]
            year_labels = [v for v in (unit_enum or []) if norm_text(v).startswith('year')]
            years_for_bin = years
            if years < 1 and months:
                values[age_f] = random.randint(0, 11)
                values[unit_f] = random.choice(months)
                years_for_bin = 0
            else:
                values[age_f] = years
                if year_labels:
                    values[unit_f] = random.choice(year_labels)
                elif unit_enum:
                    real = [v for v in unit_enum if not is_sentinel(v)]
                    if real:
                        values[unit_f] = random.choice(real)
            if bin_f in props:
                bin_enum = schema_enum(props[bin_f]) or []
                if years_for_bin >= 100:
                    label = '100+'
                else:
                    lo = int(years_for_bin // 10) * 10
                    label = f'{lo} - {lo + 9}'
                if label in bin_enum:
                    values[bin_f] = label

        # host subject ids for sporadic rows (cluster ids already set)
        if profile['kind'] == 'sporadic':
            for id_f in ('host_subject_id', 'second_host_subject_id'):
                if id_f in props and id_f not in values:
                    template = (patterns.get('byField') or {}).get(id_f)
                    if template:
                        values[id_f] = expand_pattern(template, id_f, ctx)
        for sex_f in ('host_sex', 'subject_sex', 'host_gender'):
            if sex_f in props and profile.get('sex'):
                values[sex_f] = profile['sex']
        collector_f = geo_cfg.get('collector')
        if collector_f in props and profile.get('collector'):
            values[collector_f] = profile['collector']
        if profile.get('lineage'):
            values[profile['lineage_field']] = profile['lineage']
        values.update(profile.get('typing', {}))
        if profile.get('purpose'):
            values[purpose_f] = profile['purpose']

        return {'values': values, 'collection': collection.isoformat(),
                'prefers': prefers, 'pair_parents': pair_parents, 'ctx': ctx}

    plans = []
    for size in sizes:
        profile = make_profile('cluster')
        for _ in range(size):
            plans.append(build_plan(profile))
    while len(plans) < num_rows:
        plans.append(build_plan(make_profile('sporadic')))
    random.shuffle(plans)
    return plans[:num_rows]


def fill_row(schema, plan, realism, fasta_pair=None):
    """Assemble one TSV row: planner values, generic fill, required backfill,
    then the field-pair coupling (authoritative)."""
    props = schema.get('properties', {}) or {}
    required = schema.get('required', []) or []
    row = {}
    for field, prop in props.items():
        if field == 'fasta_file_name':
            row[field] = (fasta_pair[0] if fasta_pair
                          else pick_text(field, realism, plan['ctx']))
            continue
        if field == 'fasta_header_name':
            row[field] = fasta_pair[1] if fasta_pair else plan['ctx']['isolate_id']
            continue
        if field in plan['values']:
            row[field] = plan['values'][field]
            continue
        row[field] = generate_dummy_value(field, prop, plan, realism, plan['ctx'])
    for req in required:
        if req in props and row.get(req) in (None, ''):
            row[req] = generate_dummy_value(req, props[req], plan, realism,
                                            plan['ctx'], force_nonblank=True)
    # other_* coupling — only filled when the parent is 'Other'
    other_value = norm_text(realism.get('fieldPairOtherValue', 'Other'))
    for child, parent in (realism.get('fieldPairs') or {}).items():
        if child not in props or parent not in props:
            continue
        parent_val = row.get(parent)
        if isinstance(parent_val, str) and norm_text(parent_val) == other_value:
            if not row.get(child):
                row[child] = expand_pattern(
                    realism.get('fieldPairOtherText', 'Other {label}'), child,
                    {**plan['ctx'], 'label': human_label(parent)})
        else:
            row[child] = ''
    return row


def generate_dummy_data(schema, num_rows, fasta_list, spread_evenly=False,
                        country_provinces_map=None, realism=None, cities=None,
                        stem='data'):
    """Generate realistic, cluster-aware dummy data rows (realism.json)."""
    realism = realism if realism is not None else load_realism()
    cities = cities if cities is not None else load_cities()
    properties = schema.get('properties', {}) or {}

    # If we want even spread, reorganize the fasta_list
    if spread_evenly and fasta_list:
        # Group by filename
        file_groups = {}
        for entry in fasta_list:
            filename = entry[0]
            if filename not in file_groups:
                file_groups[filename] = []
            file_groups[filename].append(entry)

        # Create interleaved list to ensure even distribution
        interleaved_list = []
        max_entries = max(len(group) for group in file_groups.values())

        for i in range(max_entries):
            for filename in sorted(file_groups.keys()):
                if i < len(file_groups[filename]):
                    interleaved_list.append(file_groups[filename][i])

        fasta_list = interleaved_list

    plans = plan_rows(num_rows, schema, realism, cities,
                      country_provinces_map or {}, stem)

    data = []
    fasta_index = 0
    for plan in plans:
        # Pick the (filename, header) pair once per row so both columns stay
        # consistent whichever order the schema lists them in.
        fasta_pair = None
        if fasta_list and ('fasta_file_name' in properties
                           or 'fasta_header_name' in properties):
            fasta_pair = fasta_list[fasta_index % len(fasta_list)]
            fasta_index += 1
        data.append(fill_row(schema, plan, realism, fasta_pair))
    return data


def main():
    parser = argparse.ArgumentParser(description='Generate dummy TSV data with randomized FASTA files')
    parser.add_argument('schema_file', help='Path to JSON schema file')
    parser.add_argument('num_rows', type=int, help='Number of rows to generate')
    parser.add_argument('output_zip', help='Output zip file path')
    parser.add_argument('--spread', type=int, default=None, 
                        help='Number of different FASTA files to spread data across (default: use all available)')
    parser.add_argument('--source-dir', default='fastas', 
                        help='Source directory containing original FASTA files (default: fastas)')
    parser.add_argument('--tsv-name', default='generated_data.tsv', 
                        help='Name for the TSV file in the zip archive (default: generated_data.tsv)')
    parser.add_argument('--seed', type=int, default=None,
                        help='Random seed for reproducible output')
    
    args = parser.parse_args()
    if args.seed is not None:
        random.seed(args.seed)
        print(f'Using random seed: {args.seed}')
    
    # Load schema
    with open('schemas/' + args.schema_file, 'r') as f:
        schema = json.load(f)
    
    # Load country-to-provinces mapping
    country_provinces_map = load_country_provinces_mapping()
    
    # Load shared realism rules (realism.json / cities.json)
    realism = load_realism()
    cities = load_cities()
    stem = os.path.splitext(os.path.basename(args.schema_file))[0]
    
    # Create randomized FASTA files in temporary directory
    temp_dir, file_mapping = create_randomized_fasta_files(args.source_dir)
    if not temp_dir:
        return
    
    try:
        # Extract headers from the temporary files
        print(f"Extracting headers from randomized files...")
        full_fasta_list = extract_headers_from_temp_dir(temp_dir, file_mapping)
        print(f"Extracted {len(full_fasta_list)} FASTA entries")
        
        if not full_fasta_list:
            print("No FASTA entries found")
            return
        
        # Get unique FASTA files
        all_unique_files = sorted(list(set(entry[0] for entry in full_fasta_list)))
        print(f"Found {len(all_unique_files)} unique FASTA files")
        
        # Determine how many files to use
        max_spread = len(all_unique_files)
        spread = args.spread if args.spread is not None else max_spread
        spread = min(spread, max_spread)
        
        # Select the files to use
        selected_files = all_unique_files[:spread]
        print(f"Spreading data across {len(selected_files)} FASTA files")
        
        # Filter FASTA list to only include selected files
        fasta_list = [entry for entry in full_fasta_list if entry[0] in selected_files]
        print(f"Using {len(fasta_list)} FASTA entries from {len(selected_files)} files")
        
        # Generate data (cluster-aware, rules from realism.json)
        data = generate_dummy_data(schema, args.num_rows, fasta_list, spread_evenly=True,
                                  country_provinces_map=country_provinces_map,
                                  realism=realism, cities=cities, stem=stem)
        
        if not data:
            print("No data generated")
            return
        
        # Create temporary TSV file
        with tempfile.NamedTemporaryFile(mode='w', suffix='.tsv', delete=False) as temp_tsv:
            temp_tsv_path = temp_tsv.name
            fieldnames = list(data[0].keys())
            
            # Process data to convert arrays to comma-separated strings
            processed_data = []
            for row in data:
                processed_row = {}
                for key, value in row.items():
                    if isinstance(value, list):
                        # Convert list to comma-separated string
                        processed_row[key] = ', '.join(str(v) for v in value)
                    else:
                        processed_row[key] = value
                processed_data.append(processed_row)
            
            writer = csv.DictWriter(temp_tsv, fieldnames=fieldnames, delimiter='\t')
            writer.writeheader()
            writer.writerows(processed_data)
        
        # Create zip archive
        with zipfile.ZipFile(args.output_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
            # Add the generated TSV
            zf.write(temp_tsv_path, arcname=args.tsv_name)
            
            # Add selected FASTA files from temp directory
            for fasta_file in selected_files:
                temp_fasta_path = os.path.join(temp_dir, fasta_file)
                if os.path.exists(temp_fasta_path):
                    zf.write(temp_fasta_path, arcname=fasta_file)
                else:
                    print(f"Warning: FASTA file {fasta_file} not found in temp directory")
        
        # Clean up temporary TSV file
        os.unlink(temp_tsv_path)
        
        print(f"Generated {args.num_rows} rows in 1 TSV file, spread across {len(selected_files)} FASTA files")
        print(f"Created zip archive: {args.output_zip}")
        print(f"Archive contains: 1 TSV file and {len(selected_files)} randomized FASTA files")
    
    finally:
        # Clean up temporary directory
        print(f"Cleaning up temporary directory: {temp_dir}")
        shutil.rmtree(temp_dir)
        print("Cleanup completed!")


if __name__ == "__main__":
    main()