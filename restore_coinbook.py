"""Restore a Coinbook backup after an explicit confirmation."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKUP_ROOT = ROOT / "backups"
MEDIA_DIR = ROOT / "coinbook_media"
from verify_backup import verify_backup_folder


def safe_extract(archive_path: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(archive_path, "r:gz") as archive:
        members = archive.getmembers()
        for member in members:
            member_path = Path(member.name)
            if member_path.is_absolute() or ".." in member_path.parts or not (member.isdir() or member.isfile()):
                raise ValueError("Το αρχείο φωτογραφιών περιέχει μη ασφαλή διαδρομή.")
            target = (destination / member_path).resolve()
            if destination.resolve() not in target.parents and target != destination.resolve():
                raise ValueError("Το αρχείο φωτογραφιών προσπαθεί να βγει από τον φάκελο επαναφοράς.")
        archive.extractall(destination, members=members)


def replace_media(staged: Path, destination: Path) -> None:
    previous = destination.with_name(destination.name + ".before-restore")
    if previous.exists():
        raise FileExistsError(f"Υπάρχει ήδη φάκελος ασφαλείας φωτογραφιών: {previous}")
    moved_old = False
    if destination.exists():
        destination.rename(previous)
        moved_old = True
    try:
        staged.rename(destination)
    except Exception:
        if moved_old and previous.exists():
            previous.rename(destination)
        raise
    if moved_old:
        shutil.rmtree(previous)


def restore_media_in_container(archive: Path) -> int:
    if not archive.is_file():
        raise FileNotFoundError(f"Δεν βρέθηκε το αρχείο φωτογραφιών: {archive}")
    target = Path("/app/coinbook_media")
    target.mkdir(parents=True, exist_ok=True)
    # The media directory is a Docker volume mount point and cannot itself be
    # renamed. Stage inside it, then replace its contents while keeping the mount.
    stage = Path(tempfile.mkdtemp(prefix=".restore-stage-", dir=target))
    try:
        safe_extract(archive, stage)
        for child in list(target.iterdir()):
            if child == stage:
                continue
            if child.is_dir():
                shutil.rmtree(child)
            else:
                child.unlink()
        for child in list(stage.iterdir()):
            child.rename(target / child.name)
        stage.rmdir()
    finally:
        if stage.exists():
            shutil.rmtree(stage, ignore_errors=True)
    return 0


def validate_backup(directory: Path, expected_mode: str) -> dict:
    directory = directory.resolve()
    if BACKUP_ROOT.resolve() not in directory.parents:
        raise ValueError(f"Το αντίγραφο πρέπει να βρίσκεται μέσα στο {BACKUP_ROOT}")
    manifest_path = directory / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("mode") != expected_mode:
        raise ValueError(f"Το αντίγραφο είναι τύπου {manifest.get('mode')!r}, αναμένεται {expected_mode!r}.")
    for key in ("database_file", "media_file"):
        filename = manifest.get(key)
        if not isinstance(filename, str) or Path(filename).name != filename or not (directory / filename).is_file():
            raise ValueError(f"Λείπει ή δεν είναι έγκυρο το αρχείο αντιγράφου: {key}")
    return manifest


def ensure_docker_app_stopped() -> None:
    result = subprocess.run(["docker", "compose", "ps", "--status", "running", "--services"], cwd=ROOT, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Δεν ήταν δυνατός ο έλεγχος του Docker Compose.")
    if "app" in result.stdout.split():
        raise RuntimeError("Σταμάτησε πρώτα την εφαρμογή με 'docker compose stop app' και ξαναδοκίμασε.")


def restore_sqlite(directory: Path, manifest: dict) -> Path:
    from backup_coinbook import backup_sqlite

    database = Path(os.environ.get("COINBOOK_DB", ROOT / "coinbook.sqlite3"))
    MEDIA_DIR.parent.mkdir(parents=True, exist_ok=True)
    staged_media = Path(tempfile.mkdtemp(prefix=".coinbook-media-stage-", dir=MEDIA_DIR.parent))
    safety = None
    try:
        safe_extract(directory / manifest["media_file"], staged_media)
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
        safety = BACKUP_ROOT / f"pre-restore-sqlite-{stamp}"
        safety.mkdir(parents=True, exist_ok=False)
        backup_sqlite(safety)
        with sqlite3.connect(directory / manifest["database_file"]) as source, sqlite3.connect(database) as target:
            source.backup(target)
        replace_media(staged_media, MEDIA_DIR)
        return safety
    except Exception as exc:
        if safety and safety.exists():
            raise RuntimeError(f"{exc} Το ασφαλές αντίγραφο της προηγούμενης κατάστασης βρίσκεται στο {safety}.") from exc
        raise
    finally:
        if staged_media.exists():
            shutil.rmtree(staged_media, ignore_errors=True)


def restore_docker(directory: Path, manifest: dict) -> Path:
    from backup_coinbook import backup_docker

    ensure_docker_app_stopped()
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%SZ")
    safety = BACKUP_ROOT / f"pre-restore-docker-{stamp}"
    safety.mkdir(parents=True, exist_ok=False)
    backup_docker(safety)

    dump_path = directory / manifest["database_file"]
    with dump_path.open("rb") as dump_stream:
        restore = subprocess.run(
            ["docker", "compose", "exec", "-T", "db", "pg_restore", "--clean", "--if-exists", "--no-owner", "--no-privileges", "-U", "coinbook", "-d", "coinbook"],
            cwd=ROOT, stdin=dump_stream, capture_output=True,
        )
    if restore.returncode:
        detail = restore.stderr.decode(errors="replace").strip() or "Η PostgreSQL δεν δέχτηκε το αντίγραφο."
        raise RuntimeError(f"{detail} Το ασφαλές αντίγραφο της προηγούμενης κατάστασης βρίσκεται στο {safety}.")

    relative = directory.relative_to(ROOT.resolve()).as_posix()
    volume = f"./{relative}:/restore:ro"
    media = subprocess.run(
        ["docker", "compose", "run", "--build", "-T", "--rm", "--no-deps", "-v", volume, "--entrypoint", "python", "app", "restore_coinbook.py", "--container-media", f"/restore/{manifest['media_file']}"],
        cwd=ROOT, capture_output=True, text=True,
    )
    if media.returncode:
        detail = media.stderr.strip() or media.stdout.strip() or "Η επαναφορά των φωτογραφιών απέτυχε."
        raise RuntimeError(f"Η PostgreSQL επανήλθε, αλλά {detail} Το ασφαλές αντίγραφο βρίσκεται στο {safety}.")
    return safety


def main() -> int:
    parser = argparse.ArgumentParser(description="Επαναφορά αντιγράφου ασφαλείας Coinbook")
    parser.add_argument("--container-media", help=argparse.SUPPRESS)
    parser.add_argument("--mode", choices=("sqlite", "docker"))
    parser.add_argument("backup", nargs="?")
    parser.add_argument("--confirm-replace", action="store_true", help="Επιβεβαιώνει αντικατάσταση της τρέχουσας βάσης και των φωτογραφιών")
    args = parser.parse_args()
    try:
        if args.container_media:
            return restore_media_in_container(Path(args.container_media))
        if not args.mode or not args.backup:
            parser.error("Χρειάζονται --mode (sqlite ή docker) και η διαδρομή φακέλου του αντιγράφου.")
        if not args.confirm_replace:
            parser.error("Η επαναφορά αντικαθιστά δεδομένα. Πρόσθεσε --confirm-replace αφού ελέγξεις το αντίγραφο.")
        directory = Path(args.backup)
        if not directory.is_absolute():
            directory = ROOT / directory
        manifest = validate_backup(directory, args.mode)
        check = verify_backup_folder(directory, args.mode, ROOT)
        print(f"Έλεγχος backup επιτυχής: {check}")
        if args.mode == "docker":
            safety = restore_docker(directory, manifest)
        else:
            safety = restore_sqlite(directory, manifest)
        print("Η επαναφορά ολοκληρώθηκε.")
        print(f"Αντίγραφο ασφαλείας της προηγούμενης κατάστασης: {safety}")
        print("Συνδέσου ξανά στο Coinbook· οι συνεδρίες δεν περιλαμβάνονται στα αντίγραφα.")
        return 0
    except Exception as exc:
        print(f"Η επαναφορά δεν ολοκληρώθηκε: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
