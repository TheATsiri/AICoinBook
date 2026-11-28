"""Merge local SQLite data into the Docker PostgreSQL database.

Read-only preview is the default. Pass --apply only after backing up PostgreSQL.
Sessions and one-time account tokens are intentionally never transferred.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import re
import shutil
import sqlite3
import sys
from pathlib import Path

import supabase_services as supabase
from server import CLOUD_MODE, USE_POSTGRES, connect, validate_cloud_configuration

SOURCE_DB = Path(os.environ.get("COINBOOK_SOURCE_DB", Path(__file__).with_name("coinbook-migration.sqlite3")))
SOURCE_MEDIA = Path(os.environ.get("COINBOOK_SOURCE_MEDIA", Path(__file__).with_name("coinbook_media")))
TARGET_MEDIA = Path(os.environ.get("COINBOOK_TARGET_MEDIA", Path(__file__).with_name("coinbook_media")))

TABLE_ORDER = (
    "users", "profiles", "privacy_settings", "posts", "comments", "conversations",
    "messages", "friend_requests", "reports", "reactions", "coin_items",
    "collection_visibility", "user_blocks", "comment_reactions", "notifications",
)
ID_TABLES = {"posts", "comments", "conversations", "messages", "friend_requests", "reports", "coin_items", "notifications"}


def media_files(source_data):
    files = {}
    for table, columns in (
        ("coin_items", ("image_path", "front_image_path", "back_image_path")),
        ("posts", ("image_path",)),
    ):
        for row in source_data.get(table, []):
            for column in columns:
                url = row.get(column)
                if not url or url in files:
                    continue
                if not re.fullmatch(r"/media/[A-Za-z0-9_-]{32}\.jpg", url):
                    raise SystemExit(f"Μη έγκυρη διαδρομή φωτογραφίας στον πίνακα {table}.")
                path = SOURCE_MEDIA / Path(url).name
                if not path.is_file():
                    raise SystemExit(f"Λείπει φωτογραφία που χρησιμοποιεί ο πίνακας {table}.")
                files[url] = path
    return files


def import_cloud(source_data, files, fingerprint):
    validate_cloud_configuration()
    with connect() as target:
        target.execute("SELECT pg_advisory_xact_lock(4823538501)")
        target.execute("LOCK TABLE " + ", ".join(TABLE_ORDER) + " IN SHARE ROW EXCLUSIVE MODE")
        previous = target.execute("SELECT source_hash FROM coinbook_imports WHERE migration_key='sqlite_import'").fetchone()
        if previous:
            if previous["source_hash"] != fingerprint:
                raise RuntimeError("The target already contains a different SQLite snapshot.")
            print("This snapshot has already been imported.")
            return
        for table in TABLE_ORDER:
            if target.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone():
                raise RuntimeError(f"The target table {table} is populated. Import requires an empty app database.")

        # Keep IDs, including links in notifications and reports to deleted content.
        for table in TABLE_ORDER:
            rows = source_data.get(table, [])
            for row in rows:
                values = dict(row)
                if table == "users":
                    values.update(password_hash=b"", password_salt=b"", last_seen=0, email_verified=0)
                insert_row(target, table, values)
            count = target.execute(f"SELECT COUNT(*) AS total FROM {table}").fetchone()["total"]
            if count != len(rows):
                raise RuntimeError(f"Row count verification failed for {table}.")
            if rows and table in ID_TABLES | {"users"}:
                target.execute(
                    "SELECT setval(pg_get_serial_sequence(?, 'id'), ?, true)",
                    (table, max(row["id"] for row in rows)),
                )
            print(f"  {table}: {count} rows verified")

        # Leave private objects in place on failure so a retry can reuse matching bytes.
        for path in files.values():
            expected = path.read_bytes()
            try:
                stored = supabase.read_media(path.name)
            except supabase.SupabaseError as exc:
                if exc.status != 404:
                    raise
                supabase.write_media(path.name, expected)
                stored = supabase.read_media(path.name)
            if hashlib.sha256(stored).digest() != hashlib.sha256(expected).digest():
                raise RuntimeError("A stored media object did not match its source checksum.")
        target.execute(
            "INSERT INTO coinbook_imports(migration_key,source_hash,imported_at) VALUES('sqlite_import',?,EXTRACT(EPOCH FROM NOW())::BIGINT)",
            (fingerprint,),
        )
    print(f"Imported into Supabase. Verified {len(files)} media objects.")


def source_rows(db: sqlite3.Connection, table: str):
    return db.execute(f'SELECT * FROM "{table}"').fetchall()


def insert_row(db, table: str, values: dict, *, ignore=False):
    columns = list(values)
    placeholders = ",".join("?" for _ in columns)
    verb = "INSERT OR IGNORE" if ignore else "INSERT"
    cursor = db.execute(f"{verb} INTO {table} ({','.join(columns)}) VALUES ({placeholders})", tuple(values[col] for col in columns))
    return cursor.lastrowid


def main() -> int:
    parser = argparse.ArgumentParser(description="Μεταφορά δεδομένων SQLite στο Coinbook PostgreSQL")
    parser.add_argument("--apply", action="store_true", help="Εκτέλεση της μεταφοράς (χωρίς αυτή την επιλογή γίνεται μόνο προεπισκόπηση)")
    args = parser.parse_args()
    if args.apply and not USE_POSTGRES:
        print("Σφάλμα: όρισε COINBOOK_DATABASE_URL σε PostgreSQL.", file=sys.stderr)
        return 2
    if not SOURCE_DB.is_file():
        print(f"Δεν βρέθηκε η παλιά βάση: {SOURCE_DB}", file=sys.stderr)
        return 2
    source_hasher = hashlib.sha256()
    with SOURCE_DB.open("rb") as source_file:
        for chunk in iter(lambda: source_file.read(1024 * 1024), b""):
            source_hasher.update(chunk)
    source_fingerprint = source_hasher.hexdigest()
    # Docker mounts the source read-only. immutable=1 prevents SQLite from
    # trying to create WAL/shared-memory lock files alongside that mount.
    source_uri = SOURCE_DB.resolve().as_uri() + "?mode=ro&immutable=1"

    with sqlite3.connect(source_uri, uri=True) as source:
        source.row_factory = sqlite3.Row
        if source.execute("PRAGMA integrity_check").fetchone()[0] != "ok" or source.execute("PRAGMA foreign_key_check").fetchone():
            raise SystemExit("SQLite integrity or foreign key validation failed.")
        available = {row[0] for row in source.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        tables = [table for table in TABLE_ORDER if table in available]
        source_data = {table: [dict(row) for row in source_rows(source, table)] for table in tables}
        counts = {table: len(source_data[table]) for table in tables}
        media_sources = media_files(source_data)

    print("Προεπισκόπηση μεταφοράς (η παλιά SQLite δεν αλλάζει):")
    for table, count in counts.items():
        print(f"  {table}: {count} εγγραφές")
    print(f"  φωτογραφίες: {len(media_sources)}")
    print("  συνεδρίες και σύνδεσμοι επαναφοράς/επιβεβαίωσης: δεν μεταφέρονται")
    if not args.apply:
        print("Δεν έγινε καμία αλλαγή. Για εκτέλεση, δημιούργησε πρώτα αντίγραφο ασφαλείας PostgreSQL και πρόσθεσε --apply.")
        return 0
    if CLOUD_MODE:
        try:
            import_cloud(source_data, media_sources, source_fingerprint)
        except Exception as exc:
            print(f"Supabase import failed ({type(exc).__name__}).", file=sys.stderr)
            if type(exc) is RuntimeError or isinstance(exc, supabase.SupabaseError):
                print(exc, file=sys.stderr)
            return 1
        return 0

    TARGET_MEDIA.mkdir(parents=True, exist_ok=True)
    created_files: list[Path] = []
    try:
        for url, source_path in media_sources.items():
            target = TARGET_MEDIA / source_path.name
            if target.exists() and target.read_bytes() != source_path.read_bytes():
                raise RuntimeError(f"Υπάρχει διαφορετική φωτογραφία με το ίδιο όνομα: {target}")
            if not target.exists():
                shutil.copy2(source_path, target)
                created_files.append(target)

        id_maps: dict[str, dict[int, int]] = {table: {} for table in ID_TABLES | {"users"}}
        counts_done: dict[str, int] = {}
        with connect() as target_db:
            target_db.execute("CREATE TABLE IF NOT EXISTS coinbook_imports (migration_key TEXT PRIMARY KEY, source_hash TEXT NOT NULL, imported_at BIGINT NOT NULL)")
            already_imported = target_db.execute("SELECT source_hash FROM coinbook_imports WHERE migration_key='sqlite_import'").fetchone()
            if already_imported:
                raise RuntimeError("Έχει ήδη γίνει εισαγωγή SQLite σε αυτή τη βάση PostgreSQL. Η μεταφορά δεν επαναλαμβάνεται για να αποφευχθούν διπλές εγγραφές.")
            # Existing accounts with the same email are reused; all foreign keys
            # from SQLite are remapped to the matching PostgreSQL account ID.
            for row in source_data.get("users", []):
                existing = target_db.execute("SELECT id FROM users WHERE lower(email)=lower(?)", (row["email"],)).fetchone()
                if existing:
                    id_maps["users"][row["id"]] = existing["id"]
                else:
                    values = {key: row[key] for key in ("email", "display_name", "password_hash", "password_salt", "created_at", "last_seen", "email_verified") if key in row}
                    id_maps["users"][row["id"]] = insert_row(target_db, "users", values)
            counts_done["users"] = len(id_maps["users"])

            # Passes that require foreign-key or polymorphic-ID remapping.
            for table in TABLE_ORDER:
                if table == "users" or table not in source_data:
                    continue
                imported = 0
                rows = source_data[table]
                for row in rows:
                    values = dict(row)
                    if table in {"profiles", "privacy_settings"}:
                        values["user_id"] = id_maps["users"][values["user_id"]]
                    elif table == "posts":
                        values["user_id"] = id_maps["users"][values["user_id"]]
                    elif table == "comments":
                        values["post_id"] = id_maps["posts"][values["post_id"]]
                        values["user_id"] = id_maps["users"][values["user_id"]]
                    elif table == "conversations":
                        values["user_a"] = id_maps["users"][values["user_a"]]
                        values["user_b"] = id_maps["users"][values["user_b"]]
                        a, b = sorted((values["user_a"], values["user_b"]))
                        values["user_a"], values["user_b"] = a, b
                        cursor = insert_row(target_db, table, {k: v for k, v in values.items() if k != "id"}, ignore=True)
                        found = target_db.execute("SELECT id FROM conversations WHERE user_a=? AND user_b=?", (a, b)).fetchone()
                        id_maps[table][row["id"]] = found["id"]
                        imported += int(cursor is not None)
                        continue
                    elif table == "messages":
                        values["conversation_id"] = id_maps["conversations"][values["conversation_id"]]
                        values["sender_id"] = id_maps["users"][values["sender_id"]]
                    elif table == "friend_requests":
                        values["sender_id"] = id_maps["users"][values["sender_id"]]
                        values["recipient_id"] = id_maps["users"][values["recipient_id"]]
                        cursor = insert_row(target_db, table, {k: v for k, v in values.items() if k != "id"}, ignore=True)
                        found = target_db.execute("SELECT id FROM friend_requests WHERE sender_id=? AND recipient_id=?", (values["sender_id"], values["recipient_id"])).fetchone()
                        id_maps[table][row["id"]] = found["id"]
                        imported += int(cursor is not None)
                        continue
                    elif table == "reports":
                        values["reporter_id"] = id_maps["users"][values["reporter_id"]]
                        if values["handled_by"] is not None:
                            values["handled_by"] = id_maps["users"][values["handled_by"]]
                        map_name = {"user": "users", "post": "posts", "comment": "comments"}[values["target_type"]]
                        values["target_id"] = id_maps[map_name][values["target_id"]]
                    elif table == "reactions":
                        values["user_id"] = id_maps["users"][values["user_id"]]
                        values["post_id"] = id_maps["posts"][values["post_id"]]
                    elif table == "coin_items":
                        values["user_id"] = id_maps["users"][values["user_id"]]
                    elif table == "comment_reactions":
                        values["user_id"] = id_maps["users"][values["user_id"]]
                        values["comment_id"] = id_maps["comments"][values["comment_id"]]
                    elif table in {"collection_visibility", "user_blocks"}:
                        for field in ("user_id", "blocker_id", "blocked_id"):
                            if field in values:
                                values[field] = id_maps["users"][values[field]]
                    elif table == "notifications":
                        values["user_id"] = id_maps["users"][values["user_id"]]
                        if values["actor_id"] is not None:
                            values["actor_id"] = id_maps["users"][values["actor_id"]]
                        map_name = {"friend_request": "friend_requests", "friend_accepted": "friend_requests", "comment": "posts", "message": "conversations"}[values["kind"]]
                        values["target_id"] = id_maps[map_name][values["target_id"]]

                    if table in ID_TABLES:
                        old_id = values.pop("id")
                        new_id = insert_row(target_db, table, values)
                        id_maps[table][old_id] = new_id
                    elif table in {"profiles", "privacy_settings"}:
                        insert_row(target_db, table, values, ignore=True)
                    else:
                        insert_row(target_db, table, values, ignore=table in {"reactions", "collection_visibility", "user_blocks", "comment_reactions"})
                    imported += 1
                counts_done[table] = imported
            target_db.execute("INSERT INTO coinbook_imports(migration_key,source_hash,imported_at) VALUES('sqlite_import',?,EXTRACT(EPOCH FROM NOW())::BIGINT)", (source_fingerprint,))
        print("Η μεταφορά ολοκληρώθηκε:")
        for table, count in counts_done.items():
            print(f"  {table}: {count} αντιστοιχίσεις/εισαγωγές")
        print("Οι συνεδρίες δεν μεταφέρθηκαν· συνδέσου ξανά στους λογαριασμούς.")
        return 0
    except Exception as exc:
        for file_path in created_files:
            file_path.unlink(missing_ok=True)
        print(f"Η μεταφορά ακυρώθηκε: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
