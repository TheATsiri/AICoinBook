"""Create a timestamped Coinbook database and photo backup."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKUP_ROOT = ROOT / "backups"
from verify_backup import verify_backup_folder


def run_to_file(command: list[str], output: Path) -> None:
    with output.open("wb") as stream:
        result = subprocess.run(command, cwd=ROOT, stdout=stream, stderr=subprocess.PIPE)
    if result.returncode:
        output.unlink(missing_ok=True)
        detail = result.stderr.decode(errors="replace").strip()
        raise RuntimeError(detail or f"Η εντολή απέτυχε: {command[0]}")


def backup_sqlite(destination: Path) -> dict:
    database = Path(os.environ.get("COINBOOK_DB", ROOT / "coinbook.sqlite3"))
    if not database.is_file():
        raise FileNotFoundError(f"Δεν βρέθηκε η SQLite βάση: {database}")
    with sqlite3.connect(database) as source, sqlite3.connect(destination / "coinbook.sqlite3") as target:
        source.backup(target)
    media = ROOT / "coinbook_media"
    with tarfile.open(destination / "coinbook-media.tar.gz", "w:gz") as archive:
        if media.is_dir():
            archive.add(media, arcname=".")
    return {"database_file": "coinbook.sqlite3", "media_file": "coinbook-media.tar.gz"}


def backup_docker(destination: Path) -> dict:
    run_to_file(["docker", "compose", "exec", "-T", "db", "pg_dump", "-U", "coinbook", "-Fc", "coinbook"], destination / "coinbook-postgres.dump")
    media_archive = destination / "coinbook-media.tar.gz"
    script = "import tarfile,sys; t=tarfile.open(fileobj=sys.stdout.buffer,mode='w|gz'); t.add('/app/coinbook_media',arcname='.'); t.close()"
    run_to_file(["docker", "compose", "run", "-T", "--rm", "--no-deps", "--entrypoint", "python", "app", "-c", script], media_archive)
    return {"database_file": "coinbook-postgres.dump", "media_file": "coinbook-media.tar.gz"}


def main() -> int:
    parser = argparse.ArgumentParser(description="Δημιουργία αντιγράφου ασφαλείας Coinbook")
    parser.add_argument("mode", choices=("sqlite", "docker"), help="sqlite για την τοπική βάση ή docker για PostgreSQL")
    args = parser.parse_args()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
    destination = BACKUP_ROOT / f"{args.mode}-{stamp}"
    destination.mkdir(parents=True, exist_ok=False)
    try:
        files = backup_sqlite(destination) if args.mode == "sqlite" else backup_docker(destination)
        manifest = {"created_at_utc": datetime.now(timezone.utc).isoformat(), "mode": args.mode, **files}
        (destination / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        verification = verify_backup_folder(destination, args.mode, ROOT)
        manifest["verification"] = verification
        (destination / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as exc:
        shutil.rmtree(destination, ignore_errors=True)
        print(f"Δεν δημιουργήθηκε το αντίγραφο ασφαλείας: {exc}", file=sys.stderr)
        return 1
    print(f"Το αντίγραφο ασφαλείας δημιουργήθηκε: {destination}")
    print(f"Βάση: {destination / files['database_file']}")
    print(f"Φωτογραφίες: {destination / files['media_file']}")
    print(f"Έλεγχος ακεραιότητας: επιτυχής ({verification['media_files']} αρχεία φωτογραφιών)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
