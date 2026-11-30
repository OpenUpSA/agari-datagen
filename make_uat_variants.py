#!/usr/bin/env python3
"""Derive SUBM-04/05/06/08 fixture variants from the generated base sets.

Run from agari-datagen (so schemas/ resolves if needed):
  python3 make_uat_variants.py

Inputs  (tests/uat/upload-fixtures/):
  subm02/sample_metadata.tsv + 1 multi-seq FASTA   (valid, 5 rows)
  subm03/sample_metadata.tsv + 4 FASTAs            (valid, 4 rows, 1 file/row)
Outputs:
  subm04/unsupported.txt            — SUBM-04 drag-drop rejection
  subm05/invalid.tsv + subm02 FASTA — SUBM-05: duplicate isolate_id,
                                      missing mandatory, invalid date format
  subm06/ (subm03 TSV minus one FASTA) — SUBM-06: one sample without sequence
  subm08/corrected.tsv              — SUBM-08 corrected re-upload
"""
import csv
import shutil
from pathlib import Path

FIX = Path.home() / "Work/Openup/AGARI/agari-frontend/website/tests/uat/upload-fixtures"
ID_COL = "isolate_id"
DATE_COL = "sample_collection_date"
MISSING_COL = "biospecimen"  # required field to blank


def read_tsv(path: Path):
    with open(path, newline="", encoding="utf-8") as f:
        rows = list(csv.DictReader(f, delimiter="\t"))
    return rows, list(rows[0].keys())


def write_tsv(path: Path, cols, rows):
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, cols, delimiter="\t")
        w.writeheader()
        w.writerows(rows)


def check_pairing(tsv_dir: Path):
    rows, _ = read_tsv(tsv_dir / "sample_metadata.tsv")
    for r in rows:
        fn, hdr = r["fasta_file_name"], r["fasta_header_name"]
        fp = tsv_dir / fn
        assert fp.exists(), f"{tsv_dir.name}: missing FASTA {fn}"
        headers = [
            ln[1:].strip()
            for ln in fp.read_text(errors="ignore").splitlines()
            if ln.startswith(">")
        ]
        ok = hdr in headers
        print(f"  {tsv_dir.name}: row {ID_COL}={r[ID_COL]!r} -> {fn} header={'OK' if ok else 'MISSING: ' + hdr}")
        assert ok, f"{tsv_dir.name}: header {hdr} not in {fn}"


def main():
    print("== pairing check (base sets) ==")
    check_pairing(FIX / "subm02")
    check_pairing(FIX / "subm03")

    # --- SUBM-04: unsupported file type --------------------------------
    d4 = FIX / "subm04"
    d4.mkdir(exist_ok=True)
    (d4 / "unsupported.txt").write_text(
        "This file type must be ignored by the upload drop zone.\n"
    )
    print("wrote subm04/unsupported.txt")

    # --- SUBM-05: duplicate id + missing mandatory + bad date ----------
    rows, cols = read_tsv(FIX / "subm02" / "sample_metadata.tsv")
    assert len(rows) >= 4, "subm02 needs >=4 rows for the three mutations"
    rows[1][ID_COL] = rows[0][ID_COL]            # duplicate isolate_id
    rows[2][MISSING_COL] = ""                    # required field empty
    rows[3][DATE_COL] = "13/45/2026"             # invalid date format
    # This file derives from subm02 — rewrite ids so they do NOT collide
    # with subm02's published rows on the shared isolates page (both
    # submissions show there). Keep row0/row1 identical (the duplicate).
    for i, r in enumerate(rows):
        r[ID_COL] = ("UAT5DUP" if i in (0, 1) else "UAT5") + r[ID_COL]
    d5 = FIX / "subm05"
    d5.mkdir(exist_ok=True)
    write_tsv(d5 / "invalid.tsv", cols, rows)
    fasta = next((FIX / "subm02").glob("*.fasta"))
    shutil.copy2(fasta, d5 / fasta.name)         # matching sequences kept
    print(f"wrote subm05/invalid.tsv (dup {ID_COL}=row0/row1, blank {MISSING_COL}, bad {DATE_COL}) + {fasta.name}")

    # --- SUBM-06: valid TSV, one sample's FASTA file omitted ------------
    rows6, cols6 = read_tsv(FIX / "subm03" / "sample_metadata.tsv")
    d6 = FIX / "subm06"
    d6.mkdir(exist_ok=True)
    write_tsv(d6 / "sample_metadata.tsv", cols6, rows6)
    files = sorted({r["fasta_file_name"] for r in rows6})
    assert len(files) >= 2, "subm06 needs >=2 distinct FASTA files"
    drop = files[-1]                              # last row's file
    missing_id = next(r[ID_COL] for r in rows6 if r["fasta_file_name"] == drop)
    for f in files[:-1]:
        shutil.copy2(FIX / "subm03" / f, d6 / f)
    print(f"wrote subm06: TSV ({len(rows6)} rows) + {len(files)-1} FASTAs; omitted {drop} (row {ID_COL}={missing_id})")

    # --- SUBM-08: corrected re-upload -----------------------------------
    # Corrected value must satisfy the validator's "Date needs to be before
    # the Sample Receive date" rule — derive it as receive_date minus one
    # day rather than a hard-coded date (which can land AFTER a random
    # receive date and fail validation).
    rows8, cols8 = read_tsv(FIX / "subm02" / "sample_metadata.tsv")
    from datetime import datetime, timedelta
    recv = datetime.strptime(rows8[0]["sample_receive_date"], "%Y-%m-%d")
    rows8[0][DATE_COL] = (recv - timedelta(days=1)).strftime("%Y-%m-%d")
    d8 = FIX / "subm08"
    d8.mkdir(exist_ok=True)
    write_tsv(d8 / "corrected.tsv", cols8, rows8)
    print(f"wrote subm08/corrected.tsv ({DATE_COL}[0]={rows8[0][DATE_COL]}, "
          f"receive={rows8[0]['sample_receive_date']})")

    # --- SUBM-07: one draft with valid + missing + invalid samples ------
    # subm05 rows: 0 valid, 1 duplicate id, 2 blank required, 3 bad date,
    # 4 valid — repoint row 4's header to a non-existent sequence so the
    # draft ends up with exactly: 1 eligible, 1 missing-sequence, 3 invalid.
    rows7, cols7 = read_tsv(d5 / "invalid.tsv")
    rows7[4]["fasta_header_name"] = "UAT_MISSING_HEADER_0404"
    d7 = FIX / "subm07"
    d7.mkdir(exist_ok=True)
    write_tsv(d7 / "combined.tsv", cols7, rows7)
    shutil.copy2(fasta, d7 / fasta.name)          # contains rows 0-3 headers
    print("wrote subm07/combined.tsv (row4 header -> UAT_MISSING_HEADER_0404) + fasta")

    # readable perms on generated TSVs
    for tsv in FIX.rglob("*.tsv"):
        tsv.chmod(0o644)
    print("done")


if __name__ == "__main__":
    main()
