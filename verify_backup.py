"""Non-destructive integrity check for a Coinbook backup folder."""
from __future__ import annotations

import sqlite3
import subprocess
import tarfile
from pathlib import Path


def verify_media_archive(path: Path) -> int:
    count = 0
    with tarfile.open(path, "r:gz") as archive:
        for member in archive.getmembers():
            if member.isdir():
                continue
            if not member.isfile() or Path(member.name).is_absolute() or ".." in Path(member.name).parts:
                raise ValueError(f"Μη έγκυρο αρχείο μέσα στο backup φωτογραφιών: {member.name}")
            stream = archive.extractfile(member)
            if stream is None:
                raise ValueError(f"Δεν μπορεί να διαβαστεί το αρχείο: {member.name}")
            with stream:
                while stream.read(1024 * 1024):
                    pass
            count += 1
    return count


def verify_sqlite(path: Path) -> dict:
    uri = path.resolve().as_uri() + "?mode=ro&immutable=1"
    with sqlite3.connect(uri, uri=True) as db:
        result = db.execute("PRAGMA integrity_check").fetchone()[0]
        if result != "ok":
            raise ValueError(f"SQLite integrity_check: {result}")
        tables = db.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table'").fetchone()[0]
        coins = db.execute("SELECT COUNT(*) FROM coin_items").fetchone()[0]
    return {"tables": tables, "coins": coins}


def verify_postgres_dump(path: Path, project_root: Path) -> int:
    command = ["docker", "compose", "exec", "-T", "db", "pg_restore", "--list"]
    with path.open("rb") as dump:
        result = subprocess.run(command, cwd=project_root, stdin=dump, capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip() or "Το PostgreSQL backup δεν μπορεί να διαβαστεί.")
    entries = [line for line in result.stdout.decode(errors="replace").splitlines() if line.strip() and not line.lstrip().startswith(";")]
    if not entries:
        raise ValueError("Το PostgreSQL backup δεν περιέχει αντικείμενα.")
    return len(entries)


def verify_backup_folder(directory: Path, mode: str, project_root: Path) -> dict:
    import json

    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("mode") != mode:
        raise ValueError("Ο τύπος του backup δεν συμφωνεί με την επιλεγμένη λειτουργία.")
    database = directory / manifest["database_file"]
    media = directory / manifest["media_file"]
    if not database.is_file() or not media.is_file():
        raise FileNotFoundError("Λείπει το αρχείο βάσης ή φωτογραφιών από το backup.")
    media_files = verify_media_archive(media)
    details = verify_sqlite(database) if mode == "sqlite" else {"dump_entries": verify_postgres_dump(database, project_root)}
    return {**details, "media_files": media_files}
