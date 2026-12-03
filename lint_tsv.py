#!/usr/bin/env python3
"""Lint a generated TSV: JSON-schema validation + semantic realism rules.

Two layers, both driven by files in this repo:

1. **Schema validation** — mirrors agari-platform ``apps/submissions`` exactly:
   cells are coerced with the same rules as ``tsv.py::tsv_to_json`` (numbers
   become int/float, ``oneOf`` resolves like ``_process_oneof_field``, blank
   date cells become ``None``), then checked with a draft-7 subset validator
   covering the keywords these seven schemas use (type, enum, pattern,
   minimum/maximum, maxLength, oneOf/anyOf/allOf, required,
   additionalProperties, items). ``format: date`` is intentionally ignored —
   the platform's ``Draft7Validator`` is constructed without a format checker
   too, date shape comes from each field's ``pattern``.

2. **Semantic rules** from ``realism.json`` — the cross-field contradictions a
   schema cannot see: date ordering around the collection anchor, ``other_*``
   coupling, age/unit/bin agreement, vaccination triple, health state vs
   onset/outcome, country/province hierarchy, collector country tag, travel
   consistency, future dates, and generator-noise free text.

Usage::

    python lint_tsv.py --schema schemas/ecoli.json --tsv out/generated_data.tsv
    python lint_tsv.py --schema schemas/mpox.json --tsv base.tsv --skip-errors

Exit codes: 0 = clean, 1 = violations found, 2 = usage/IO error.

``--skip-errors`` excludes rows that already fail schema validation from the
semantic checks (they are the deliberately error-injected rows); they are
still counted in the report.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
DEFAULT_REALISM = HERE / "realism.json"
DEFAULT_HIERARCHY = HERE / "africa_hierarchical_enriched.json"
DEFAULT_CITIES = HERE / "cities.json"

SENTINELS = {
    "missing", "not collected", "not provided", "not applicable",
    "restricted access",
}

# ---------------------------------------------------------------------------
# Coercion — port of agari-platform/apps/submissions/tsv.py (subset)
# ---------------------------------------------------------------------------


def _is_blank(value: Any) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


def _convert_to_number(value: Any) -> Any:
    if _is_blank(value) or not isinstance(value, str):
        return None
    value = value.strip()
    try:
        return float(value) if "." in value else int(value)
    except ValueError:
        return value


def _process_array_field(value: Any, split_regex: str | None = None) -> list[str]:
    if _is_blank(value) or not isinstance(value, str):
        return []
    value = value.strip()
    if not value:
        return []
    try:
        parts = re.split(split_regex, value) if split_regex else value.split(",")
    except re.error:
        parts = value.split(",")
    return [part.strip() for part in parts if part.strip()]


_SPLIT_DEFAULT = r",\s*"


def _process_oneof_field(value: Any, field_schema: dict) -> Any:
    options = field_schema.get("oneOf", [])
    if _is_blank(value):
        for option in options:
            if option.get("type") == "string" and option.get("format") == "date":
                return None
        return ""

    if isinstance(value, str):
        value = value.strip()

    for option in options:
        if option.get("maxLength") == 0:
            continue
        option_type = option.get("type")
        if option_type == "number":
            try:
                return float(value) if "." in str(value) else int(str(value))
            except (ValueError, TypeError):
                continue
        if option_type == "array":
            split_values = _process_array_field(
                value, field_schema.get("x-split-regex", _SPLIT_DEFAULT)
            )
            if split_values:
                return split_values
        if "enum" in option and value in option["enum"]:
            return value
    return str(value) if value is not None else ""


def _coerce(value: Any, field_schema: dict) -> Any:
    if "oneOf" in field_schema:
        return _process_oneof_field(value, field_schema)
    field_type = field_schema.get("type")
    if field_type == "array":
        return _process_array_field(value, field_schema.get("x-split-regex"))
    if field_type == "number":
        return _convert_to_number(value)
    if field_type == "string":
        if field_schema.get("format") == "date":
            return value if not _is_blank(value) else None
        return value if not _is_blank(value) else ""
    return None if _is_blank(value) else value


# ---------------------------------------------------------------------------
# Draft-7 subset validation
# ---------------------------------------------------------------------------


def _type_ok(instance: Any, type_name: str) -> bool:
    if type_name == "string":
        return isinstance(instance, str)
    if type_name == "number":
        return isinstance(instance, (int, float)) and not isinstance(instance, bool)
    if type_name == "integer":
        if isinstance(instance, bool):
            return False
        if isinstance(instance, int):
            return True
        return isinstance(instance, float) and instance.is_integer()
    if type_name == "boolean":
        return isinstance(instance, bool)
    if type_name == "null":
        return instance is None
    if type_name == "array":
        return isinstance(instance, list)
    if type_name == "object":
        return isinstance(instance, dict)
    return True


def _value_errors(instance: Any, subs: dict, path: str) -> list[str]:
    """Errors for one value against one (sub)schema; empty list = matches."""
    errors: list[str] = []
    if not isinstance(subs, dict):
        return errors

    declared_type = subs.get("type")
    if declared_type is not None and not _type_ok(instance, declared_type):
        return [f"{path}: expected type {declared_type}, got {instance!r}"]

    if "enum" in subs and instance not in subs["enum"]:
        return [f"{path}: {instance!r} not in enum"]
    if "const" in subs and instance != subs["const"]:
        errors.append(f"{path}: {instance!r} != const {subs['const']!r}")

    if isinstance(instance, str):
        if "pattern" in subs and not re.search(subs["pattern"], instance):
            errors.append(f"{path}: {instance!r} does not match {subs['pattern']}")
        if "maxLength" in subs and len(instance) > subs["maxLength"]:
            errors.append(f"{path}: longer than {subs['maxLength']}")
        if "minLength" in subs and len(instance) < subs["minLength"]:
            errors.append(f"{path}: shorter than {subs['minLength']}")

    if isinstance(instance, (int, float)) and not isinstance(instance, bool):
        if "minimum" in subs and instance < subs["minimum"]:
            errors.append(f"{path}: {instance} < minimum {subs['minimum']}")
        if "maximum" in subs and instance > subs["maximum"]:
            errors.append(f"{path}: {instance} > maximum {subs['maximum']}")

    if isinstance(instance, list) and "items" in subs:
        for i, item in enumerate(instance):
            errors.extend(_value_errors(item, subs["items"], f"{path}[{i}]"))

    for key in ("oneOf", "anyOf"):
        if key in subs:
            branches = subs[key]
            matches = [b for b in branches if not _value_errors(instance, b, path)]
            min_match, max_match = (1, 1) if key == "oneOf" else (1, len(branches))
            if not (min_match <= len(matches) <= max_match):
                errors.append(
                    f"{path}: {key} matched {len(matches)}/{len(branches)} branches"
                )
    if "allOf" in subs:
        for b in subs["allOf"]:
            errors.extend(_value_errors(instance, b, path))
    return errors


def validate_row(data: dict, schema: dict) -> list[str]:
    """Validate one coerced row; returns a list of error strings."""
    errors: list[str] = []
    properties = schema.get("properties") or {}
    for req in schema.get("required") or []:
        if req not in data:
            errors.append(f"{req}: required field missing")
    if schema.get("additionalProperties") is False:
        for key in data:
            if key not in properties:
                errors.append(f"{key}: additional property not allowed")
    for key, value in data.items():
        if key in properties:
            errors.extend(_value_errors(value, properties[key], key))
    return errors


# ---------------------------------------------------------------------------
# Loaders
# ---------------------------------------------------------------------------


def load_json(path: Path) -> Any:
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def read_tsv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    text = path.read_text(encoding="utf-8").replace("\r\n", "\n").replace("\r", "\n")
    text = text.lstrip("\ufeff")
    reader = csv.reader(io.StringIO(text), delimiter="\t", skipinitialspace=True)
    raw_rows = [r for r in reader]
    if not raw_rows:
        raise ValueError("empty TSV")
    headers = [h.strip() for h in raw_rows[0]]
    rows: list[dict[str, str]] = []
    for raw in raw_rows[1:]:
        if not raw or all(cell == "" for cell in raw):
            continue
        rows.append({
            h: (raw[i] if i < len(raw) else "")
            for i, h in enumerate(headers)
            if h
        })
    return headers, rows


def build_hierarchy(path: Path) -> dict[str, set[str]]:
    tree = load_json(path)
    mapping: dict[str, set[str]] = {}

    def walk(node: dict, country: str | None) -> None:
        ntype = node.get("type")
        name = node.get("name")
        current = country
        if ntype == "country":
            current = name
            mapping.setdefault(current, set())
        elif ntype == "province" and current and name:
            mapping[current].add(name)
        for child in node.get("children") or []:
            walk(child, current)

    walk(tree, None)
    return mapping


def schema_enum(prop: dict) -> list[Any] | None:
    """The enum a property constrains to (top level or inside oneOf/anyOf)."""
    if prop.get("enum"):
        return list(prop["enum"])
    for branch in (*prop.get("oneOf", []), *prop.get("anyOf", [])):
        if isinstance(branch, dict) and branch.get("enum"):
            return list(branch["enum"])
    return None


def schema_string_fields(schema: dict) -> dict[str, dict]:
    """Fields that hold a plain (non-enum) string after coercion."""
    out = {}
    for name, prop in (schema.get("properties") or {}).items():
        if schema_enum(prop):
            continue
        eff = prop
        if "oneOf" in prop:
            branches = [b for b in prop["oneOf"] if b.get("maxLength") != 0]
            eff = branches[0] if branches else prop
        if eff.get("type") == "string":
            out[name] = prop
    return out


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def parse_date(value: Any) -> date | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        return datetime.strptime(value.strip(), "%Y-%m-%d").date()
    except ValueError:
        return None


def norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", text).strip().lower()


def is_sentinel(value: Any) -> bool:
    return isinstance(value, str) and norm(value) in SENTINELS


def present(value: Any) -> bool:
    """A cell that carries information (post-coercion)."""
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    if isinstance(value, list):
        return bool(value)
    return True


# ---------------------------------------------------------------------------
# Semantic rule checks — each yields (row_index, field, detail)
# ---------------------------------------------------------------------------


def check_dates(rows, schema, realism, skipped):
    rules = realism.get("dateRules", {})
    anchor_field = rules.get("anchor", "sample_collection_date")
    today = date.today()
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        anchor = parse_date(row.get(anchor_field))
        for direction, spec in (("before", rules.get("before", {})),
                                ("after", rules.get("after", {}))):
            for field, (lo, hi) in spec.items():
                d = parse_date(row.get(field))
                if d is None:
                    continue
                if anchor is None:
                    continue
                if direction == "before":
                    ok = anchor - timedelta(days=hi) <= d <= anchor - timedelta(days=lo)
                    expect = f"within {lo}-{hi} days BEFORE {anchor_field}"
                else:
                    upper = min(anchor + timedelta(days=hi), today)
                    lower = anchor + timedelta(days=lo)
                    if lower > upper:
                        lower = upper  # anchor near today: after-dates clamp to today
                    ok = lower <= d <= upper
                    expect = f"within {lo}-{hi} days AFTER {anchor_field} (<= {today})"
                if not ok:
                    yield i, field, f"{d} violates {expect}"
        # every date field must be parseable and not in the future
        for field in schema.get("properties", {}):
            if not field.endswith("_date"):
                continue
            raw = row.get(field)
            if not present(raw):
                continue
            d = parse_date(raw)
            if d is None:
                yield i, field, f"unparseable date {raw!r}"
            elif d > today:
                yield i, field, f"{d} is in the future"


def check_field_pairs(rows, schema, realism, skipped):
    pairs = realism.get("fieldPairs", {})
    other_value = norm(realism.get("fieldPairOtherValue", "Other"))
    props = schema.get("properties") or {}
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        for child, parent in pairs.items():
            if child not in props or parent not in props:
                continue
            child_val, parent_val = row.get(child), row.get(parent)
            child_on = present(child_val)
            parent_is_other = present(parent_val) and norm(str(parent_val)) == other_value
            if child_on and not present(parent_val):
                yield i, child, f"filled but {parent} is blank"
            elif child_on and not parent_is_other:
                yield i, child, f"{child_val!r} but {parent}={parent_val!r} != 'Other'"
            elif parent_is_other and not child_on and not is_sentinel(parent_val):
                yield i, child, f"{parent}='Other' but {child} is blank"


def _age_years(age: float, unit: Any) -> float | None:
    u = norm(str(unit)) if unit else ""
    if u.startswith("year"):
        return float(age)
    if u.startswith("month"):
        return float(age) / 12.0
    if u.startswith("day"):
        return float(age) / 365.0
    return None


def _bin_label(years: float) -> str:
    if years >= 100:
        return "100+"
    lo = int(years // 10) * 10
    return f"{lo} - {lo + 9}"


def check_ages(rows, schema, realism, skipped):
    props = schema.get("properties") or {}
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        for rule in realism.get("ageRules", []):
            age_f, unit_f = rule.get("age"), rule.get("unit")
            bin_f = rule.get("bin")
            if age_f not in props:
                continue
            age = row.get(age_f)
            if not isinstance(age, (int, float)) or isinstance(age, bool):
                continue
            unit = row.get(unit_f) if unit_f else None
            if unit_f in props and not present(unit):
                yield i, age_f, f"age {age} present but {unit_f} is blank"
                continue
            if present(unit) and is_sentinel(unit):
                yield i, age_f, f"age {age} with sentinel unit {unit!r}"
                continue
            years = _age_years(age, unit)
            if years is None:
                continue
            if bin_f and bin_f in props:
                bin_val = row.get(bin_f)
                if not present(bin_val):
                    yield i, bin_f, f"age {age} present but {bin_f} is blank"
                elif is_sentinel(bin_val):
                    yield i, bin_f, f"age {age} ({years:.0f}y) with sentinel bin {bin_val!r}"
                else:
                    labels = schema_enum(props[bin_f]) or []
                    expected = _bin_label(years)
                    if labels and expected in labels and str(bin_val).strip() != expected:
                        yield i, bin_f, f"age {age} {unit!r} => expected {expected!r}, got {bin_val!r}"


def check_vaccination(rows, schema, realism, skipped):
    cfg = realism.get("vaccination", {})
    props = schema.get("properties") or {}
    status_f = cfg.get("status")
    if status_f not in props:
        return
    doses_f, date_f = cfg.get("doses"), cfg.get("date")
    by_status = cfg.get("byStatus", {})
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        status = row.get(status_f)
        if not present(status) or is_sentinel(status):
            continue
        spec = by_status.get(status)
        doses = row.get(doses_f) if doses_f else None
        last = parse_date(row.get(date_f)) if date_f else None
        anchor = parse_date(row.get(realism.get("dateRules", {}).get("anchor", "sample_collection_date")))
        if spec is None:
            # status outside the rules (schema-specific wording) — no opinion
            continue
        # only an explicit "date": null (Not Vaccinated) forbids a dose date;
        # statuses that carry dateOffsetDays have no "date" key at all
        no_date = "date" in spec and spec["date"] is None
        if no_date and last is not None:
            yield i, date_f, f"status {status!r} but last-dose date {last} present"
        if isinstance(doses, (int, float)) and not isinstance(doses, bool):
            want = spec.get("doses")
            if want and not (want[0] <= doses <= want[-1]):
                yield i, doses_f, f"status {status!r} implies doses {want}, got {doses}"
            if doses > 0 and no_date:
                yield i, doses_f, f"status {status!r} implies 0 doses, got {doses}"
        if last and anchor and last > anchor:
            yield i, date_f, f"last dose {last} after collection {anchor}"


def check_health(rows, schema, realism, skipped):
    cfg = realism.get("health", {})
    props = schema.get("properties") or {}
    state_f = cfg.get("state")
    if state_f not in props:
        return
    onset_f = cfg.get("onset")
    outcome_fields = [f for f in cfg.get("outcomes", []) if f in props]
    by_state = cfg.get("byState", {})
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        state = row.get(state_f)
        if not present(state) or is_sentinel(state):
            continue
        spec = by_state.get(state)
        if spec is None:
            continue  # a state outside the rules (schema wording) — no opinion
        onset = parse_date(row.get(onset_f)) if onset_f in props else None
        if spec.get("onset") is None and onset is not None:
            yield i, onset_f or state_f, f"state {state!r} but symptom onset {onset} present"
        for out_f in outcome_fields:
            outcome = row.get(out_f)
            if not present(outcome) or is_sentinel(outcome):
                continue
            if outcome == "Deceased" and state != "Deceased":
                yield i, out_f, f"outcome 'Deceased' but state {state!r}"
            if state == "Deceased" and outcome != "Deceased":
                yield i, out_f, f"state 'Deceased' but outcome {outcome!r}"


def _province_matches(province: str, candidates: set[str]) -> bool:
    """Exact membership, or the enum value extending a hierarchy name
    ('Adrar DZA' -> 'Adrar'). One direction only — the reverse made
    'Kita' (Mali) match Uganda's 'Kitgum'."""
    if province in candidates:
        return True
    p = norm(province)
    return any(p.startswith(norm(c)) for c in candidates)


def check_geo(rows, schema, realism, skipped, hierarchy, cities):
    props = schema.get("properties") or {}
    geo_cfg = realism.get("geo", {})
    city_field = geo_cfg.get("city")
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        country = row.get("geo_loc_name_country")
        for group in geo_cfg.get("groups", []):
            country_f, province_f = group.get("country"), group.get("province")
            if province_f not in props:
                continue
            province = row.get(province_f)
            if not present(province):
                continue
            if country_f not in props or not present(row.get(country_f)):
                yield i, province_f, f"province {province!r} without country"
                continue
            g_country = row.get(country_f)
            known = hierarchy.get(g_country)
            if known and not _province_matches(str(province), known):
                yield i, province_f, f"{province!r} not in {g_country} ({len(known)} provinces)"
        # city must belong to the row's country when we have a curated list
        if (city_field and city_field in props and present(row.get(city_field))
                and not schema_enum(props[city_field])
                and present(country) and country in cities):
            allowed = cities[country]
            if str(row[city_field]).strip() not in allowed:
                yield i, city_field, f"{row[city_field]!r} not a listed city of {country}"


def check_collector(rows, schema, realism, skipped):
    cfg = realism.get("geo", {})
    field = cfg.get("collector")
    props = schema.get("properties") or {}
    if field not in props or not cfg.get("collectorMustMatchCountry"):
        return
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        collector = row.get(field)
        country = row.get("geo_loc_name_country")
        if not present(collector) or not present(country):
            continue
        m = re.search(r"\(([^)]+)\)\s*$", str(collector))
        if m:
            tag, home = norm(m.group(1)), norm(str(country))
            if tag != home and home not in tag and tag not in home:
                yield i, field, f"collector tagged ({m.group(1)}) but country is {country}"


def check_travel(rows, schema, realism, skipped):
    cfg = realism.get("travelRules", {})
    props = schema.get("properties") or {}
    history_f = cfg.get("historyField")
    dest_f = cfg.get("destinationField")
    dep_f = cfg.get("departureField")
    if dest_f not in props:
        return
    no_values = {"no", "none", "no travel", "n"}
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        home = row.get("geo_loc_name_country")
        dest = row.get(dest_f)
        dep = parse_date(row.get(dep_f)) if dep_f in props else None
        history = row.get(history_f) if history_f in props else None
        if not present(dest) or not present(home):
            continue
        travels = str(dest).strip() != str(home).strip()
        if history_f in props and present(history) and not is_sentinel(history):
            wants = not norm(str(history)).startswith("no")
            if wants and not travels:
                yield i, dest_f, f"travel_history={history!r} but destination == home country"
            if not wants and travels:
                yield i, dest_f, f"travel_history={history!r} but destination {dest!r} != home {home!r}"
        if travels:
            if dep_f in props and not present(row.get(dep_f)):
                yield i, dep_f, f"destination {dest!r} != home but departure date blank"
            elif dep and dep > date.today():
                yield i, dep_f, f"departure {dep} in the future"


def check_free_text(rows, schema, realism, skipped):
    cfg = realism.get("freeTextSanity", {})
    patterns = [re.compile(p) for p in cfg.get("bannedPatterns", [])]
    allow = cfg.get("allowIfContains", [])
    fields = schema_string_fields(schema)
    date_fields = {
        n for n, p in (schema.get("properties") or {}).items()
        if p.get("format") == "date" or (p.get("type") == "string" and p.get("pattern"))
    }
    for i, row in enumerate(rows):
        if i in skipped:
            continue
        for field in fields:
            if field in date_fields:
                continue
            value = row.get(field)
            if not present(value) or not isinstance(value, str):
                continue
            value = value.strip()
            if any(token in value for token in allow):
                continue
            for pat in patterns:
                if pat.search(value):
                    yield i, field, f"suspicious free text {value!r}"
                    break


# ---------------------------------------------------------------------------
# Clustering summary (informational)
# ---------------------------------------------------------------------------


def summarise(headers, rows, schema) -> list[str]:
    lines = []
    id_fields = [f for f in ("case_id", "case_identifier", "outbreak_id") if f in headers]
    grouped: dict[str, int] = Counter()
    for row in rows:
        for f in id_fields:
            v = row.get(f, "")
            if v.strip():
                grouped[v.strip()] += 1
                break
    clustered_rows = sum(grouped.values())
    if id_fields:
        multi = {k: v for k, v in grouped.items() if v > 1}
        lines.append(
            f"  ids: {len(grouped)} distinct ({', '.join(id_fields)}), "
            f"{len(multi)} shared by >1 row, {clustered_rows}/{len(rows)} rows carry an id"
        )
    country_f = "geo_loc_name_country"
    province_f = "geo_loc_name_state_province_territory"
    if country_f in headers and province_f in headers:
        pairs = Counter(
            (r.get(country_f, "").strip(), r.get(province_f, "").strip())
            for r in rows
            if r.get(country_f, "").strip()
        )
        top6 = sum(c for _, c in pairs.most_common(6))
        lines.append(
            f"  geography: {len(pairs)} country/province pairs, "
            f"top-6 hold {top6}/{len(rows)} rows ({100 * top6 / max(len(rows), 1):.0f}%)"
        )
    anchor = "sample_collection_date"
    if anchor in headers and grouped:
        by_id: dict[str, list[date]] = defaultdict(list)
        for row in rows:
            for f in id_fields:
                v = row.get(f, "").strip()
                if v:
                    d = parse_date(row.get(anchor))
                    if d:
                        by_id[v].append(d)
                    break
        spans = [(max(ds) - min(ds)).days for ds in by_id.values() if len(ds) > 1]
        if spans:
            lines.append(
                f"  cluster date windows: min {min(spans)}d, max {max(spans)}d, "
                f"median {sorted(spans)[len(spans) // 2]}d (target <= "
                f"{7 + 14}d)"
            )
    return lines


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--schema", required=True, help="Path to the JSON schema")
    parser.add_argument("--tsv", required=True, help="Path to the TSV to lint")
    parser.add_argument("--realism", default=str(DEFAULT_REALISM))
    parser.add_argument("--hierarchy", default=str(DEFAULT_HIERARCHY))
    parser.add_argument("--cities", default=str(DEFAULT_CITIES))
    parser.add_argument(
        "--skip-errors", action="store_true",
        help="Exclude schema-invalid rows from semantic checks (error-injection runs)",
    )
    parser.add_argument("--max-examples", type=int, default=5)
    args = parser.parse_args(argv)

    try:
        schema = load_json(Path(args.schema))
        realism = load_json(Path(args.realism))
        hierarchy = build_hierarchy(Path(args.hierarchy))
        cities = (load_json(Path(args.cities)) or {}).get("cities", {})
        headers, rows = read_tsv(Path(args.tsv))
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    properties = schema.get("properties") or {}

    # Coerce everything once: schema validation and the semantic checks both
    # operate on the platform's post-`tsv_to_json` view of the row.
    coerced_rows: list[dict[str, Any]] = []
    schema_failures: dict[int, list[str]] = {}
    for i, raw in enumerate(rows):
        coerced = {
            col: (_coerce(val, properties[col]) if col in properties else (None if not val.strip() else val))
            for col, val in raw.items()
        }
        coerced_rows.append(coerced)
        errs = validate_row(coerced, schema)
        if errs:
            schema_failures[i] = errs

    print(f"== schema validation ({Path(args.schema).name}) ==")
    print(f"  {len(rows)} rows, {len(rows) - len(schema_failures)} OK, "
          f"{len(schema_failures)} with errors")
    for i in list(schema_failures)[: args.max_examples]:
        for err in schema_failures[i][:3]:
            print(f"    row {i + 1}: {err}")
    total_schema_errors = sum(len(v) for v in schema_failures.values())

    skipped = set(schema_failures) if args.skip_errors else set()
    if args.skip_errors and skipped:
        print(f"  (--skip-errors: {len(skipped)} invalid rows excluded from semantic checks)")

    # -- layer 2: semantic rules (on coerced rows) --------------------------
    checks = [
        ("date_order", check_dates),
        ("field_pairs", check_field_pairs),
        ("age_consistency", check_ages),
        ("vaccination", check_vaccination),
        ("health_state", check_health),
        ("geo_hierarchy", lambda r, s, rl, sk: check_geo(r, s, rl, sk, hierarchy, cities)),
        ("collector_country", check_collector),
        ("travel", check_travel),
        ("free_text", check_free_text),
    ]
    print("\n== semantic rules ==")
    semantic_total = 0
    for name, fn in checks:
        hits = list(fn(coerced_rows, schema, realism, skipped))
        semantic_total += len(hits)
        status = "OK" if not hits else f"{len(hits)} violation(s)"
        print(f"  {name:<20} {status}")
        for row_i, field, detail in hits[: args.max_examples]:
            print(f"    row {row_i + 1}, {field}: {detail}")

    # -- clustering summary -------------------------------------------------
    info = summarise(headers, rows, schema)
    if info:
        print("\n== clustering (info) ==")
        for line in info:
            print(line)

    total = total_schema_errors + semantic_total
    print(f"\n{'FAIL' if total else 'PASS'}: {total_schema_errors} schema error(s), "
          f"{semantic_total} semantic violation(s)")
    return 1 if total else 0


if __name__ == "__main__":
    sys.exit(main())
