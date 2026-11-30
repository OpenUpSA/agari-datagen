#!/usr/bin/env python3
"""
Regression test: fasta_file_name and fasta_header_name must always come from the
same FASTA record, regardless of the order the schema lists them in.

Guards against the off-by-one swap where the header index was only advanced when
'fasta_header_name' was processed (broken for schemas that list
'fasta_header_name' before 'fasta_file_name', e.g. cholera/mpox/sarscov/malaria).
"""

import sys

sys.path.insert(0, '.')

from generate_dummy_tsv import generate_dummy_data

FASTA_LIST = [
    ('alpha.fasta', 'Alpha_1'),
    ('alpha.fasta', 'Alpha_2'),
    ('beta.fasta', 'Beta_1'),
    ('beta.fasta', 'Beta_2'),
]

SCHEMAS = {
    'file-first': {
        'properties': {
            'fasta_file_name': {'type': 'string'},
            'fasta_header_name': {'type': 'string'},
            'isolate_id': {'type': 'string'},
        },
        'required': ['fasta_file_name', 'fasta_header_name', 'isolate_id'],
    },
    'header-first': {
        'properties': {
            'fasta_header_name': {'type': 'string'},
            'fasta_file_name': {'type': 'string'},
            'isolate_id': {'type': 'string'},
        },
        'required': ['fasta_file_name', 'fasta_header_name', 'isolate_id'],
    },
}


def test_pairing():
    valid_pairs = set(FASTA_LIST)
    failures = []

    for schema_name, schema in SCHEMAS.items():
        for spread in (False, True):
            for num_rows in (2, 5, 9):
                rows = generate_dummy_data(schema, num_rows, list(FASTA_LIST), spread_evenly=spread)
                label = f"{schema_name} spread={spread} rows={num_rows}"

                if len(rows) != num_rows:
                    failures.append(f"{label}: expected {num_rows} rows, got {len(rows)}")

                for index, row in enumerate(rows):
                    pair = (row['fasta_file_name'], row['fasta_header_name'])
                    if pair not in valid_pairs:
                        failures.append(f"{label}: row {index} has mismatched pair {pair}")

                with_spread = {row['fasta_file_name'] for row in rows}
                if spread and len(rows) > 2 and len(with_spread) != len({f for f, _ in FASTA_LIST}):
                    failures.append(f"{label}: spread_evenly did not use both files ({with_spread})")

                print(f"  {'✓' if not failures else '✗'} {label}: {len(rows)} rows checked")

    return failures


if __name__ == '__main__':
    print("Regression test: FASTA file/header pairing\n")
    problems = test_pairing()

    if problems:
        print(f"\n✗ {len(problems)} mismatched row(s) found:")
        for problem in problems:
            print(f"  - {problem}")
        sys.exit(1)

    print("\n✓ Every row referenced a file that actually contains its header")
