
# Dummy TSV Generator

Generate dummy TSV data with randomized FASTA files based on JSON schema.

## Features

- Generate TSV data from JSON schemas
- Randomize FASTA file names and headers
- Add field constraints to limit values
- Optionally inject validation errors for testing
- Use unique-names-generator only for injected error values (data fields use realism.json patterns)
- **Hierarchical validation**: Ensures provinces/states are children of their respective countries

## Local Development

```bash
npm install
npm start
```

Then open http://localhost:3000

## Netlify Deployment

This project is configured to deploy on Netlify:

1. Connect your GitHub repository to Netlify
2. Use these build settings:
   - **Build command:** (leave empty or `echo 'No build needed'`)
   - **Publish directory:** `.`
   - **Functions directory:** `.netlify/functions`

The configuration is in `netlify.toml`.

## Usage

1. Select a JSON schema from the dropdown
2. Enter a submission name (e.g., "MPOX", "COVID")
3. Set the number of rows to generate
4. Optionally add field constraints — pick a preset (outbreak, travel, single-country, recent, vaccination, pediatric) or add rows of field / operator / value dropdowns; dates support `= / ≤ / ≥ / between`, numbers `= / < / > / between` (repeat a field with = to pick randomly among values)
5. Optionally enable validation error injection
6. Click "⚡ Generate" — rows appear on the preview immediately; tweak any
   constraint and the map/charts/table regenerate live (debounced). Click
   "⬇ Download ZIP" when you are happy to get the TSV + FASTA archive.
After generation the preview appears on the right — a dashboard-style view
of the just-generated rows (no upload needed); the generator and its
constraints/filters live on the left and are the only things in that column:

- **Map tab** (default) — Africa map with donut markers per province (segments =
  the selected breakdown field), 12-month stats card, stacked-area timeline,
  clickable legend and a country→province location filter — mirroring the
  agari-frontend pathogen dashboard (same basemap geojsons, slim-copied into
  `maps/`; rivers/lakes skipped to save 42 MB).
- **Table tab** — all generated rows with sticky headers and an any-column
  text filter (handy before uploading to the platform).
- **Load TSV** — the same panel can open any TSV directly (e.g. the file
  from a CLI-generated zip), so CLI output previews too.
## File Structure

- `index.html` - Main application interface
- `app.js` - JavaScript logic
- `server.js` - Local development server
- `.netlify/functions/api.js` - Netlify serverless function
- `schemas/` - JSON schema files
- `fastas/` - FASTA files for randomization
- `realism.json` - Shared realism rules (date chains, field pairs, clusters, hotspots, pathogen preferences)
- `cities.json` - City lists per hotspot country for `geo_loc_name_city`
- `lint_tsv.py` - Schema + semantic linter for generated TSVs
- `preview.js` - Preview panel logic (TSV parse, aggregates, map, charts, table)
- `maps/` - Slim map asset copy from agari-frontend (countries/provinces/labels)
- `test_realism.py` - Realism regression tests
- `africa_hierarchical_enriched.json` - Hierarchical geographic data for country-province validation

## Realism rules, clustering & linting

Both generators (the CLI `generate_dummy_tsv.py` and the browser `app.js`) run
the same cluster-aware engine, driven by two shared data files:

- **`realism.json`** - date chains around the collection anchor, `other_*`
  field coupling, age/unit/bin derivation, vaccination and health-state rules,
  travel rules, weighted geo hotspots, cluster parameters and per-pathogen
  enum preferences (organism, lineage pools, typing fields, collectors).
- **`cities.json`** - curated city lists per hotspot country.

Generated rows cluster the way outbreak data does:

- **Epi clusters** - ~60% of rows belong to outbreak clusters (size 8-25)
  sharing `case_id`/`outbreak_id`, a host profile, collector and a
  lineage/typing subset; `purpose_of_sampling` prefers the outbreak value.
- **Geographic hotspots** - rows concentrate in a handful of weighted
  country/province pairs (so map bubbles cluster), with matching cities and
  country-tagged collectors.
- **Temporal clusters** - each cluster's collection dates fall in a 7-21 day
  window spread across the last 12 months; every other date derives from that
  anchor (onset <= collection <= receive <= sequencing, nothing in the future).
- **Lineage/typing groups** - cluster members share lineage/serotype/ST values.

Verify any generated TSV with the linter - JSON-schema validation that mirrors
the platform's `tsv_to_json` coercion, plus the semantic rules above:

```bash
python3 lint_tsv.py --schema schemas/ecoli.json --tsv generated_data.tsv
# exit 0 = clean; for error-injection runs add --skip-errors
```

Regression tests: `python3 test_realism.py` - all seven schemas must lint
clean, plus cluster/hotspot/date-window assertions, `--seed` reproducibility
and a no-random-free-text check.

Notes: the browser generator is non-deterministic by design. Constraints
feed the planner for date, age, geography, health, vaccination and travel
fields — so ranges and presets keep the output coherent (lint-clean); other
fields are pinned at fill time.

## Hierarchical Geographic Validation

The generator automatically validates that `geo_loc_name_state_province_territory` values are children of the selected `geo_loc_name_country`. This uses the `africa_hierarchical_enriched.json` file to build a country-to-provinces mapping at runtime.

When a country is selected, the generator will:
1. Filter the available provinces to only those belonging to that country
2. Randomly select from the valid provinces for that country
3. Fall back to the full province list if no mapping is found

This applies to all geographic field pairs:
- `geo_loc_name_country` → `geo_loc_name_state_province_territory`
- `host_residence_geo_loc_name_country` → `host_residence_geo_loc_name_state_province_territory`
- `location_of_exposure_geo_loc_name_country` → `location_of_exposure_geo_loc_name_state_province_territory`

## Legacy Python Tool

The original Python tool is still available:

```bash
python generate_dummy_tsv.py mpox.json 50 mpox.zip --spread 10 --tsv-name mpox.tsv
```

Add `--seed N` for reproducible output (same seed -> identical TSV).
