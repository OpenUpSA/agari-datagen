#!/usr/bin/env python3
"""Realism regression tests: generated data must be schema-valid,
self-consistent (lint_tsv) and visibly clustered.

Runs under pytest or standalone::

    python3 test_realism.py
"""

import csv
import json
import os
import random
import re
import tempfile
from collections import Counter
from datetime import datetime

from generate_dummy_tsv import (
    generate_dummy_data,
    load_cities,
    load_country_provinces_mapping,
    load_realism,
)
import lint_tsv

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEMA_DIR = os.path.join(HERE, 'schemas')
STEMS = ['cholera', 'ecoli', 'klebsiella', 'malariaHuman', 'malariaVector', 'mpox', 'sarscov']
NUM_ROWS = 150

_MAPPING = None
_REALISM = None
_CITIES = None


def _shared_context():
    global _MAPPING, _REALISM, _CITIES
    if _MAPPING is None:
        _MAPPING = load_country_provinces_mapping()
        _REALISM = load_realism()
        _CITIES = load_cities()
    return _MAPPING, _REALISM, _CITIES


def _fasta_list(n=10):
    """Synthetic (file, header) pairs — enough to fill the FASTA columns."""
    return [(f'FILE_{i}.fasta', f'SEQ-{i:04d}') for i in range(n)]


def _generate(stem, seed=42, rows=NUM_ROWS):
    random.seed(seed)
    with open(os.path.join(SCHEMA_DIR, f'{stem}.json'), encoding='utf-8') as f:
        schema = json.load(f)
    mapping, realism, cities = _shared_context()
    data = generate_dummy_data(schema, rows, _fasta_list(), spread_evenly=False,
                               country_provinces_map=mapping,
                               realism=realism, cities=cities, stem=stem)
    return schema, data


def _write_tsv(path, rows):
    headers = list(rows[0].keys())
    with open(path, 'w', newline='', encoding='utf-8') as f:
        writer = csv.DictWriter(f, fieldnames=headers, delimiter='\t')
        writer.writeheader()
        for row in rows:
            writer.writerow({
                k: (', '.join(str(v) for v in value) if isinstance(value, list) else value)
                for k, value in row.items()
            })


def _lint(stem, tsv_path):
    return lint_tsv.main([
        '--schema', os.path.join(SCHEMA_DIR, f'{stem}.json'),
        '--tsv', str(tsv_path),
    ])


def test_all_schemas_lint_clean():
    """Every schema generates rows that pass schema + semantic validation."""
    with tempfile.TemporaryDirectory() as tmp:
        for stem in STEMS:
            _, rows = _generate(stem)
            tsv = os.path.join(tmp, f'{stem}.tsv')
            _write_tsv(tsv, rows)
            assert _lint(stem, tsv) == 0, f'{stem}: lint reported violations'


def test_clusters():
    """Epi clusters exist: shared case ids, geo hotspots, tight date
    windows, shared lineage inside a cluster."""
    _, rows = _generate('ecoli')

    ids = Counter()
    for row in rows:
        value = (row.get('case_id') or '').strip()
        if value:
            ids[value] += 1
    shared = {k: v for k, v in ids.items() if v >= 3}  # size>=4 by design;
    assert len(shared) >= 2, f'expected >=2 real clusters, got {len(shared)}'
    assert max(shared.values()) >= 4, 'expected a cluster with >=4 rows'

    pairs = Counter(
        (r.get('geo_loc_name_country'), r.get('geo_loc_name_state_province_territory'))
        for r in rows
    )
    top6 = sum(count for _, count in pairs.most_common(6))
    assert top6 >= 0.5 * len(rows), f'top-6 geo pairs hold {top6}/{len(rows)}'

    for case_id in shared:
        dates = sorted(
            r['sample_collection_date']
            for r in rows
            if (r.get('case_id') or '') == case_id
        )
        span = (datetime.strptime(dates[-1], '%Y-%m-%d')
                - datetime.strptime(dates[0], '%Y-%m-%d')).days
        assert span <= 21, f'cluster {case_id} spans {span}d (>21)'

        lineages = {
            (r.get('lineage_name') or '').strip()
            for r in rows
            if (r.get('case_id') or '') == case_id
        }
        lineages.discard('')
        assert len(lineages) <= 1, f'cluster {case_id} mixes lineages {lineages}'


def test_seed_reproducible():
    """Same --seed => byte-identical rows (fixtures stay stable)."""
    _, first = _generate('mpox', seed=123)
    _, second = _generate('mpox', seed=123)
    assert first == second


def test_no_generator_noise():
    """No adjective-colour-animal or long random-alnum strings anywhere."""
    banned = [re.compile(r'^[a-z]+(-[a-z]+){2}$'), re.compile(r'^[A-Za-z0-9]{18,}$')]
    allow = ('SAMN', 'SRR', 'ERR', 'DRR', 'GCA', 'GCF', 'PRJNA', 'PRJEB', ' ')
    _, rows = _generate('ecoli')
    for i, row in enumerate(rows):
        for field, value in row.items():
            if not isinstance(value, str) or not value:
                continue
            if any(token in value for token in allow):
                continue
            for pattern in banned:
                assert not pattern.search(value), (
                    f'row {i} field {field}: suspicious free text {value!r}')


def test_isolate_ids_are_unique():
    """The platform rejects a TSV that repeats an isolate_id (UAT SUBM-05);
    with a 4-digit pattern, 2,000 rows would collide dozens of times."""
    for stem in ('cholera', 'mpox'):
        _, rows = _generate(stem, seed=7, rows=2000)
        ids = [row['isolate_id'] for row in rows]
        assert len(set(ids)) == len(ids), Counter(ids).most_common(3)


def test_multi_value_fields_never_repeat_a_value():
    """Some schema enums list a value twice (cholera's dfrA1); a generated
    list must still hold distinct values, or the platform rejects the row."""
    for stem in ('cholera', 'klebsiella', 'sarscov'):
        _, rows = _generate(stem, seed=3, rows=1000)
        for row in rows:
            for field, value in row.items():
                if isinstance(value, list):
                    assert len(value) == len(set(value)), (stem, field, value)


if __name__ == '__main__':
    failures = 0
    for name in sorted(globals()):
        if name.startswith('test_') and callable(globals()[name]):
            try:
                globals()[name]()
                print(f'  \u2713 {name}')
            except AssertionError as exc:
                failures += 1
                print(f'  \u2717 {name}: {exc}')
    print('ALL PASS' if not failures else f'{failures} test(s) FAILED')
    raise SystemExit(1 if failures else 0)
