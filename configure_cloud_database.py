"""Provision the private Coinbook schema and its restricted PostgreSQL login."""

import os
from getpass import getpass
from pathlib import Path

import psycopg
from psycopg import sql

from server import CLOUD_MODE, DATABASE_URL, USE_POSTGRES, init_db


def main():
    if not CLOUD_MODE or not USE_POSTGRES:
        raise SystemExit("Set COINBOOK_CLOUD_MODE=1 and use the Supabase owner PostgreSQL connection.")
    with psycopg.connect(DATABASE_URL, connect_timeout=10) as owner:
        owner.execute("CREATE SCHEMA IF NOT EXISTS coinbook_private")
        owner.execute("REVOKE ALL ON SCHEMA coinbook_private FROM PUBLIC, anon, authenticated, service_role")
    init_db()
    with psycopg.connect(DATABASE_URL, connect_timeout=10) as owner:
        if not owner.execute("SELECT 1 FROM pg_roles WHERE rolname='coinbook_app'").fetchone():
            password = os.environ.get("COINBOOK_RUNTIME_PASSWORD") or getpass("New coinbook_app database password: ")
            if len(password) < 24:
                raise SystemExit("Use a generated password of at least 24 characters.")
            owner.execute(sql.SQL("CREATE ROLE coinbook_app LOGIN PASSWORD {}").format(sql.Literal(password)))
        owner.execute("GRANT USAGE ON SCHEMA coinbook_private TO coinbook_app")
        owner.execute(
            "GRANT SELECT,INSERT,UPDATE,DELETE ON "
            + ", ".join(
                f"coinbook_private.{name}"
                for name in (
                    "users", "sessions", "profiles", "privacy_settings", "posts", "comments",
                    "conversations", "messages", "notifications", "user_blocks", "reports",
                    "friend_requests", "reactions", "coin_items", "collection_visibility", "comment_reactions",
                )
            )
            + " TO coinbook_app"
        )
        owner.execute("GRANT SELECT ON coinbook_private.schema_migrations TO coinbook_app")
        owner.execute("GRANT USAGE ON ALL SEQUENCES IN SCHEMA coinbook_private TO coinbook_app")
        password_schema = Path(__file__).with_name("supabase") / "migrations" / "202611280001_username_password.sql"
        owner.execute(password_schema.read_text(encoding="utf-8"))
    print("Private schema and restricted coinbook_app role are ready.")


if __name__ == "__main__":
    main()
