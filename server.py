"""Coinbook MVP API. Run locally with: python server.py"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
import base64
import binascii
import io
import ipaddress
import warnings
import smtplib
import ssl
from email.message import EmailMessage
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse
from uuid import UUID
from PIL import Image, ImageOps, UnidentifiedImageError
import supabase_services as supabase

ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get("COINBOOK_DB", ROOT / "coinbook.sqlite3"))
DATABASE_URL = os.environ.get("COINBOOK_DATABASE_URL", "").strip()
USE_POSTGRES = DATABASE_URL.startswith(("postgres://", "postgresql://"))
CLOUD_MODE = os.environ.get("COINBOOK_CLOUD_MODE") == "1"
EDGE_SECRET = os.environ.get("COINBOOK_EDGE_SECRET", "")
HOST = os.environ.get("COINBOOK_HOST", "127.0.0.1")
PORT = int(os.environ.get("COINBOOK_PORT", os.environ.get("PORT", "8000")))
MODERATOR_EMAIL = os.environ.get("COINBOOK_MODERATOR_EMAIL", "").strip().lower()
COINBOOK_PUBLIC_URL = os.environ.get("COINBOOK_PUBLIC_URL", f"http://127.0.0.1:{PORT}").rstrip("/")
SMTP_HOST = os.environ.get("COINBOOK_SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("COINBOOK_SMTP_PORT", "587"))
SMTP_USER = os.environ.get("COINBOOK_SMTP_USER", "").strip()
SMTP_PASSWORD = os.environ.get("COINBOOK_SMTP_PASSWORD", "")
SMTP_FROM = os.environ.get("COINBOOK_SMTP_FROM", SMTP_USER).strip()
SESSION_TTL = 60 * 60 * 24 * (1 if CLOUD_MODE else 14)
PBKDF2_ROUNDS = 600_000
MAX_BODY = 12 * 1024 * 1024
MAX_IMAGE_BYTES = 4 * 1024 * 1024
MEDIA_DIR = ROOT / "coinbook_media"
COOKIE_NAME = "coinbook_session"
AUTH_ATTEMPTS: dict[str, list[float]] = {}


class HybridRow(dict):
    """Mapping-style row that also preserves SQLite's numeric indexing."""
    def __getitem__(self, key):
        if isinstance(key, int):
            return tuple(self.values())[key]
        return super().__getitem__(key)


class PostgresCursor:
    def __init__(self, cursor, lastrowid=None):
        self._cursor = cursor
        self.lastrowid = lastrowid
        self.rowcount = cursor.rowcount

    @staticmethod
    def _row(row):
        return HybridRow(row) if row is not None else None

    def fetchone(self):
        return self._row(self._cursor.fetchone())

    def fetchall(self):
        return [self._row(row) for row in self._cursor.fetchall()]


class PostgresConnection:
    """Small adapter for the existing parameterized SQL and SQLite-like rows."""
    ID_TABLES = {"users", "friend_requests", "reports", "messages", "posts", "comments", "coin_items", "notifications", "conversations"}

    def __init__(self, connection):
        self._connection = connection

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, traceback):
        try:
            if exc_type:
                self._connection.rollback()
            else:
                self._connection.commit()
        finally:
            self._connection.close()
        return False

    def _execute(self, statement, parameters):
        try:
            return self._connection.execute(statement, parameters)
        except Exception as exc:
            import psycopg
            if isinstance(exc, psycopg.IntegrityError):
                raise sqlite3.IntegrityError(str(exc)) from exc
            if isinstance(exc, psycopg.Error):
                raise sqlite3.Error(str(exc)) from exc
            raise

    @staticmethod
    def _sql(statement: str) -> str:
        statement = statement.strip()
        if statement.upper() == "BEGIN IMMEDIATE":
            statement = "BEGIN"
        returning = ""
        returning_match = re.search(r"\s+RETURNING\s+.+$", statement, re.I)
        if returning_match:
            returning = statement[returning_match.start():]
            statement = statement[:returning_match.start()]
        ignored = statement.upper().startswith("INSERT OR IGNORE INTO ")
        if ignored:
            statement = re.sub(r"^INSERT OR IGNORE INTO", "INSERT INTO", statement, flags=re.I)
            if re.search(r"\bSELECT\b", statement, re.I) and not re.search(r"\bWHERE\b", statement, re.I):
                statement += " WHERE TRUE"
            statement += " ON CONFLICT DO NOTHING"
        statement = re.sub(r"\s+COLLATE\s+NOCASE\b", "", statement, flags=re.I)
        statement = re.sub(r"\bLIKE\b", "ILIKE", statement, flags=re.I)
        statement = statement.replace("?", "%s")
        return statement + returning

    def execute(self, statement: str, parameters=()):
        statement = statement.strip()
        if statement.upper().startswith("PRAGMA "):
            return PostgresCursor(self._connection.cursor())
        if statement.upper().startswith("INSERT OR IGNORE INTO ") or statement.upper().startswith("INSERT INTO "):
            match = re.match(r"INSERT(?: OR IGNORE)? INTO\s+(\w+)", statement, re.I)
            table = match.group(1).lower() if match else ""
            if table in self.ID_TABLES and not re.search(r"\bRETURNING\b", statement, re.I):
                statement += " RETURNING id"
                cursor = self._execute(self._sql(statement), parameters)
                row = cursor.fetchone()
                return PostgresCursor(cursor, next(iter(row.values())) if row else None)
        cursor = self._execute(self._sql(statement), parameters)
        return PostgresCursor(cursor)


def postgres_schema_statement(statement: str) -> str:
    statement = statement.strip()
    if not statement or statement.upper().startswith("PRAGMA "):
        return ""
    statement = re.sub(r"\bINTEGER\s+PRIMARY\s+KEY\b", "BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY", statement, flags=re.I)
    statement = re.sub(r"\bINTEGER\b", "BIGINT", statement, flags=re.I)
    statement = re.sub(r"\bBLOB\b", "BYTEA", statement, flags=re.I)
    statement = re.sub(r"\s+COLLATE\s+NOCASE\b", "", statement, flags=re.I)
    return statement


def connect():
    if USE_POSTGRES:
        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError as exc:
            raise RuntimeError("Για PostgreSQL εγκατάστησε τις εξαρτήσεις του requirements.txt.") from exc
        connection = psycopg.connect(DATABASE_URL, row_factory=dict_row, connect_timeout=10)
        if CLOUD_MODE:
            try:
                connection.execute("SET search_path TO coinbook_private")
            except Exception:
                connection.close()
                raise
        return PostgresConnection(connection)
    db = sqlite3.connect(DB_PATH, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def init_db() -> None:
    with connect() as db:
        schema = """
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
          display_name TEXT NOT NULL, password_hash BLOB NOT NULL,
          password_salt BLOB NOT NULL, created_at INTEGER NOT NULL,
          last_seen INTEGER NOT NULL, email_verified INTEGER NOT NULL DEFAULT 1 CHECK(email_verified IN (0,1))
        );
        CREATE TABLE IF NOT EXISTS account_tokens (
          token_hash BLOB PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          purpose TEXT NOT NULL CHECK(purpose IN ('verify_email','password_reset')),
          expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS account_tokens_user ON account_tokens(user_id,purpose,expires_at);
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash BLOB PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS profiles (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          bio TEXT NOT NULL DEFAULT '' CHECK(length(bio) <= 280),
          location TEXT NOT NULL DEFAULT '' CHECK(length(location) <= 80),
          created_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS privacy_settings (
          user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          profile_visibility TEXT NOT NULL DEFAULT 'members' CHECK(profile_visibility IN ('members','friends','private')),
          posts_visibility TEXT NOT NULL DEFAULT 'members' CHECK(posts_visibility IN ('members','friends')),
          online_visibility TEXT NOT NULL DEFAULT 'friends' CHECK(online_visibility IN ('friends','hidden')),
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS posts (
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 600),
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS posts_created_at ON posts(created_at DESC);
        CREATE TABLE IF NOT EXISTS comments (
          id INTEGER PRIMARY KEY, post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 500),
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, created_at);
        CREATE TABLE IF NOT EXISTS conversations (
          id INTEGER PRIMARY KEY, user_a INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_b INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, UNIQUE(user_a,user_b), CHECK(user_a < user_b)
        );
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
          created_at INTEGER NOT NULL, read_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS messages_conversation ON messages(conversation_id,id DESC);
        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
          kind TEXT NOT NULL CHECK(kind IN ('friend_request','friend_accepted','comment','message')),
          target_id INTEGER NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id,read_at,created_at DESC);
        CREATE TABLE IF NOT EXISTS user_blocks (
          blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, PRIMARY KEY(blocker_id,blocked_id), CHECK(blocker_id <> blocked_id)
        );
        CREATE TABLE IF NOT EXISTS reports (
          id INTEGER PRIMARY KEY, reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          target_type TEXT NOT NULL CHECK(target_type IN ('post','comment','user')),
          target_id INTEGER NOT NULL, reason TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '' CHECK(length(details) <= 500),
          status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved','dismissed')),
          created_at INTEGER NOT NULL, handled_by INTEGER REFERENCES users(id) ON DELETE SET NULL, handled_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS reports_queue ON reports(status,created_at DESC);
        CREATE TABLE IF NOT EXISTS friend_requests (
          id INTEGER PRIMARY KEY, sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','declined')),
          created_at INTEGER NOT NULL, UNIQUE(sender_id, recipient_id), CHECK(sender_id <> recipient_id)
        );
        CREATE TABLE IF NOT EXISTS reactions (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, PRIMARY KEY(user_id, post_id)
        );
        CREATE TABLE IF NOT EXISTS coin_items (
          id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
          country TEXT NOT NULL CHECK(length(country) BETWEEN 1 AND 60),
          year INTEGER, denomination TEXT NOT NULL CHECK(length(denomination) BETWEEN 1 AND 40),
          condition TEXT NOT NULL CHECK(condition IN ('Ακυκλοφόρητο','Εξαιρετικό','Πολύ καλό','Καλό','Μέτριο')),
          collection_name TEXT NOT NULL DEFAULT 'Χωρίς κατηγορία' CHECK(length(collection_name) BETWEEN 1 AND 60),
          description TEXT NOT NULL DEFAULT '' CHECK(length(description) <= 600),
          image_path TEXT,
          front_image_path TEXT,
          back_image_path TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS coin_items_owner ON coin_items(user_id, created_at DESC);
        CREATE TABLE IF NOT EXISTS collection_visibility (
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          collection_name TEXT NOT NULL CHECK(length(collection_name) BETWEEN 1 AND 60),
          visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','friends','public')),
          updated_at INTEGER NOT NULL,
          PRIMARY KEY(user_id, collection_name)
        );
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL
        );
        """
        if USE_POSTGRES:
            for statement in schema.split(";"):
                converted = postgres_schema_statement(statement)
                if converted:
                    db.execute(converted)
        else:
            db.executescript(schema)
        applied_versions = {row["version"] for row in db.execute("SELECT version FROM schema_migrations").fetchall()}
        if 1 not in applied_versions:
            user_columns = database_columns(db, "users")
            if "email_verified" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1 CHECK(email_verified IN (0,1))")
            db.execute("INSERT INTO schema_migrations(version,name,applied_at) VALUES(1,?,?)", ("email verification", int(time.time())))
        if 2 not in applied_versions:
            coin_columns = database_columns(db, "coin_items")
            for column, definition in (("image_path", "TEXT"), ("front_image_path", "TEXT"), ("back_image_path", "TEXT")):
                if column not in coin_columns:
                    db.execute(f"ALTER TABLE coin_items ADD COLUMN {column} {definition}")
            if "visibility" not in coin_columns:
                db.execute("ALTER TABLE coin_items ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','friends','public'))")
                db.execute("UPDATE coin_items SET visibility=COALESCE((SELECT cv.visibility FROM collection_visibility cv WHERE cv.user_id=coin_items.user_id AND cv.collection_name=coin_items.collection_name),'private')")
            db.execute("UPDATE coin_items SET front_image_path=image_path WHERE front_image_path IS NULL AND image_path IS NOT NULL")
            db.execute("INSERT INTO schema_migrations(version,name,applied_at) VALUES(2,?,?)", ("coin images and visibility", int(time.time())))
        if 3 not in applied_versions:
            post_columns = database_columns(db, "posts")
            if "image_path" not in post_columns:
                db.execute("ALTER TABLE posts ADD COLUMN image_path TEXT")
            db.execute("INSERT INTO schema_migrations(version,name,applied_at) VALUES(3,?,?)", ("post photos", int(time.time())))
        if 4 not in applied_versions:
            db.execute("CREATE TABLE IF NOT EXISTS comment_reactions (comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL, PRIMARY KEY(comment_id,user_id))")
            db.execute("INSERT INTO schema_migrations(version,name,applied_at) VALUES(4,?,?)", ("comment reactions", int(time.time())))
        if CLOUD_MODE and 5 not in applied_versions:
            db.execute("ALTER TABLE users ADD COLUMN auth_subject TEXT UNIQUE")
            db.execute("CREATE UNIQUE INDEX users_normalized_email ON users (lower(email))")
            db.execute("CREATE TABLE coinbook_imports (migration_key TEXT PRIMARY KEY, source_hash TEXT NOT NULL, imported_at BIGINT NOT NULL)")
            db.execute("INSERT INTO schema_migrations(version,name,applied_at) VALUES(5,?,?)", ("Supabase identity mapping", int(time.time())))
        db.execute("INSERT OR IGNORE INTO profiles(user_id,created_at) SELECT id,created_at FROM users")
        db.execute("INSERT OR IGNORE INTO privacy_settings(user_id,updated_at) SELECT id,created_at FROM users")


def database_columns(db, table: str) -> set[str]:
    if USE_POSTGRES:
        rows = db.execute("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name=?", (table,)).fetchall()
        return {row["column_name"] for row in rows}
    return {row["name"] for row in db.execute(f"PRAGMA table_info({table})")}


def validate_cloud_configuration() -> None:
    project = urlparse(supabase.PROJECT_URL)
    if not USE_POSTGRES or project.scheme != "https" or not project.netloc or not supabase.SECRET_KEY.startswith("sb_secret_"):
        raise RuntimeError("Cloud mode requires PostgreSQL, an HTTPS Supabase project URL, and a Supabase secret key.")


def delete_media_file(filename: str) -> None:
    if CLOUD_MODE:
        try:
            supabase.delete_media(filename)
        except supabase.SupabaseError:
            print("[Coinbook] Media cleanup failed.")
    else:
        (MEDIA_DIR / filename).unlink(missing_ok=True)


def password_digest(password: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)


def create_account_token(user_id: int, purpose: str) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    ttl = 24 * 60 * 60 if purpose == "verify_email" else 30 * 60
    with connect() as db:
        db.execute("DELETE FROM account_tokens WHERE user_id=? AND purpose=?", (user_id,purpose))
        db.execute("INSERT INTO account_tokens(token_hash,user_id,purpose,expires_at,created_at) VALUES(?,?,?,?,?)", (hashlib.sha256(token.encode("ascii")).digest(),user_id,purpose,now+ttl,now))
    return token


def send_account_link(email: str, purpose: str, token: str) -> str:
    mode = "verify" if purpose == "verify_email" else "reset"
    query = urlencode({"mode": mode, "token": token})
    link = f"{COINBOOK_PUBLIC_URL}/account-action.html?{query}"
    if not SMTP_HOST:
        action = "Verify email" if mode == "verify" else "Reset password"
        print(f"\n[Coinbook local email] {action}: {link}\n")
        return "local"
    if not SMTP_FROM:
        raise RuntimeError("Έχει οριστεί SMTP server, αλλά λείπει το COINBOOK_SMTP_FROM.")
    message = EmailMessage()
    message["Subject"] = "Επιβεβαίωση email Coinbook" if mode == "verify" else "Ανάκτηση κωδικού Coinbook"
    message["From"] = SMTP_FROM
    message["To"] = email
    if mode == "verify":
        message.set_content(f"Για να επιβεβαιώσεις το email σου στο Coinbook, άνοιξε τον σύνδεσμο (ισχύει για 24 ώρες):\n\n{link}\n")
    else:
        message.set_content(f"Για να αλλάξεις τον κωδικό σου στο Coinbook, άνοιξε τον σύνδεσμο (ισχύει για 30 λεπτά):\n\n{link}\nΑν δεν ζήτησες αλλαγή, αγνόησε αυτό το μήνυμα.\n")
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        if SMTP_USER:
            smtp.login(SMTP_USER, SMTP_PASSWORD)
        smtp.send_message(message)
    return "sent"


class Handler(BaseHTTPRequestHandler):
    server_version = "Coinbook"

    @staticmethod
    def is_moderator(user: sqlite3.Row) -> bool:
        return bool(MODERATOR_EMAIL and user["email"].lower() == MODERATOR_EMAIL)

    @staticmethod
    def can_view_profile(db: sqlite3.Connection, viewer_id: int, owner_id: int) -> bool:
        if viewer_id == owner_id:
            return True
        settings = db.execute("SELECT profile_visibility FROM privacy_settings WHERE user_id=?", (owner_id,)).fetchone()
        visibility = settings["profile_visibility"] if settings else "members"
        if visibility == "members":
            return True
        if visibility == "private":
            return False
        return db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (viewer_id,owner_id,owner_id,viewer_id)).fetchone() is not None

    @staticmethod
    def can_view_posts(db: sqlite3.Connection, viewer_id: int, owner_id: int) -> bool:
        if viewer_id == owner_id:
            return True
        settings = db.execute("SELECT posts_visibility FROM privacy_settings WHERE user_id=?", (owner_id,)).fetchone()
        if not settings or settings["posts_visibility"] == "members":
            return True
        return db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (viewer_id,owner_id,owner_id,viewer_id)).fetchone() is not None

    @staticmethod
    def visible_comment_likers(db: sqlite3.Connection, viewer_id: int, comment_id: int) -> list[str]:
        rows = db.execute("SELECT u.id user_id,u.display_name FROM comment_reactions cr JOIN users u ON u.id=cr.user_id WHERE cr.comment_id=? AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?)) ORDER BY cr.created_at,u.display_name", (comment_id,viewer_id,viewer_id)).fetchall()
        return [row["display_name"] for row in rows if Handler.can_view_profile(db, viewer_id, row["user_id"])]

    @staticmethod
    def can_view_coin(db: sqlite3.Connection, viewer_id: int, owner_id: int, visibility: str) -> bool:
        if viewer_id == owner_id:
            return True
        blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (viewer_id,owner_id,owner_id,viewer_id)).fetchone()
        if blocked or not Handler.can_view_profile(db, viewer_id, owner_id):
            return False
        if visibility == "public":
            return True
        if visibility == "friends":
            return db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (viewer_id,owner_id,owner_id,viewer_id)).fetchone() is not None
        return False

    def log_message(self, fmt: str, *args: object) -> None:
        # Avoid writing emails, request bodies, or credentials to routine logs.
        print(f"[{self.log_date_time_string()}] {self.address_string()} {fmt % args}")

    def end_headers(self) -> None:
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        super().end_headers()

    def json_response(self, status: int, payload: object, extra_headers: dict[str, str] | None = None) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        for name, value in (extra_headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(raw)

    def fail(self, status: int, message: str) -> None:
        self.json_response(status, {"error": message})

    def read_json(self) -> dict:
        if self.headers.get_content_type() != "application/json":
            raise ValueError("Απαιτείται JSON αίτημα.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError as exc:
            raise ValueError("Μη έγκυρο μέγεθος αιτήματος.") from exc
        if length < 1 or length > MAX_BODY:
            raise ValueError("Το αίτημα είναι κενό ή πολύ μεγάλο.")
        try:
            data = json.loads(self.rfile.read(length))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise ValueError("Μη έγκυρο JSON.") from exc
        if not isinstance(data, dict):
            raise ValueError("Μη έγκυρα δεδομένα.")
        return data

    def valid_origin(self) -> bool:
        origin = self.headers.get("Origin")
        if not origin:
            return False
        if CLOUD_MODE:
            return origin == self.headers.get("X-Coinbook-Origin")
        parsed = urlparse(origin)
        host = self.headers.get("Host", "")
        return parsed.netloc.lower() == host.lower() and parsed.scheme in ("http", "https")

    def require_edge(self) -> bool:
        if not CLOUD_MODE:
            return True
        supplied = self.headers.get("X-Coinbook-Edge", "")
        if hmac.compare_digest(supplied.encode(), EDGE_SECRET.encode()):
            return True
        self.fail(404, "Δεν βρέθηκε η υπηρεσία.")
        return False

    def get_user(self) -> sqlite3.Row | None:
        jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
        morsel = jar.get(COOKIE_NAME)
        if morsel is None:
            return None
        token_hash = hashlib.sha256(morsel.value.encode("ascii", errors="ignore")).digest()
        now = int(time.time())
        with connect() as db:
            row = db.execute("SELECT users.id, email, display_name FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?", (token_hash, now)).fetchone()
            if row:
                db.execute("UPDATE users SET last_seen=? WHERE id=?", (now, row["id"]))
        return row

    def require_user(self) -> sqlite3.Row | None:
        user = self.get_user()
        if not user:
            self.fail(401, "Χρειάζεται να συνδεθείς για να συνεχίσεις.")
        return user

    def rate_limited(self) -> bool:
        now = time.time()
        key = self.client_address[0]
        recent = [stamp for stamp in AUTH_ATTEMPTS.get(key, []) if now - stamp < 900]
        AUTH_ATTEMPTS[key] = recent
        if len(recent) >= 10:
            return True
        recent.append(now)
        return False

    def issue_session(self, user_id: int) -> str:
        token = secrets.token_urlsafe(32)
        now = int(time.time())
        with connect() as db:
            db.execute("INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", (hashlib.sha256(token.encode()).digest(), user_id, now + SESSION_TTL, now))
            db.execute("DELETE FROM sessions WHERE expires_at<=?", (now,))
        secure = "; Secure" if CLOUD_MODE or self.headers.get("X-Forwarded-Proto", "").lower() == "https" else ""
        return f"{COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_TTL}; HttpOnly; SameSite=Strict{secure}"

    def do_GET(self) -> None:
        path = urlparse(self.path).path
        if path == "/health" and CLOUD_MODE:
            try:
                with connect() as db:
                    ready = db.execute("SELECT 1 FROM schema_migrations WHERE version=5").fetchone()
            except (sqlite3.Error, OSError, RuntimeError):
                ready = None
            self.json_response(200 if ready else 503, {"ok": bool(ready)})
            return
        if not self.require_edge():
            return
        if path.startswith("/api/"):
            self.api_get(path)
        else:
            self.static_file(path)

    def do_POST(self) -> None:
        if not self.require_edge():
            return
        path = urlparse(self.path).path
        if not self.valid_origin():
            self.fail(403, "Το αίτημα προήλθε από μη έγκυρη πηγή.")
            return
        if path.startswith("/api/"):
            self.api_post(path)
        else:
            self.fail(404, "Δεν βρέθηκε η σελίδα.")

    def do_DELETE(self) -> None:
        if not self.require_edge():
            return
        path = urlparse(self.path).path
        if not self.valid_origin():
            self.fail(403, "Το αίτημα προήλθε από μη έγκυρη πηγή.")
            return
        if path == "/api/session":
            jar = cookies.SimpleCookie(self.headers.get("Cookie", ""))
            morsel = jar.get(COOKIE_NAME)
            if morsel:
                digest = hashlib.sha256(morsel.value.encode("ascii", errors="ignore")).digest()
                with connect() as db:
                    session = db.execute("SELECT user_id FROM sessions WHERE token_hash=?", (digest,)).fetchone()
                    db.execute("DELETE FROM sessions WHERE token_hash=?", (digest,))
                    if session:
                        db.execute("UPDATE users SET last_seen=0 WHERE id=?", (session["user_id"],))
            secure = "; Secure" if CLOUD_MODE else ""
            self.json_response(200, {"ok": True}, {"Set-Cookie": f"{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict{secure}"})
            return
        blocked_match = re.fullmatch(r"/api/blocks/(\d+)", path)
        if blocked_match:
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                db.execute("DELETE FROM user_blocks WHERE blocker_id=? AND blocked_id=?", (user["id"], int(blocked_match.group(1))))
            self.json_response(200, {"ok": True})
            return
        friend_match = re.fullmatch(r"/api/friends/(\d+)", path)
        if friend_match:
            user = self.require_user()
            if not user:
                return
            friend_id = int(friend_match.group(1))
            with connect() as db:
                cursor = db.execute("DELETE FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (user["id"],friend_id,friend_id,user["id"]))
            if cursor.rowcount == 0:
                self.fail(404, "Η φιλία δεν βρέθηκε.")
                return
            self.json_response(200, {"ok": True})
            return
        match = re.fullmatch(r"/api/coins/(\d+)", path)
        if match:
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                coin = db.execute("SELECT image_path,front_image_path,back_image_path FROM coin_items WHERE id=? AND user_id=?", (int(match.group(1)), user["id"])).fetchone()
                cursor = db.execute("DELETE FROM coin_items WHERE id=? AND user_id=?", (int(match.group(1)), user["id"]))
            if cursor.rowcount == 0:
                self.fail(404, "Το νόμισμα δεν βρέθηκε στη συλλογή σου.")
                return
            if coin:
                for image_path in {coin["image_path"], coin["front_image_path"], coin["back_image_path"]} - {None}:
                    filename = Path(image_path).name
                    if re.fullmatch(r"[A-Za-z0-9_-]{32}\.jpg", filename):
                        self.delete_media_if_unreferenced(image_path)
            self.json_response(200, {"ok": True})
            return
        self.fail(404, "Δεν βρέθηκε η σελίδα.")

    def api_get(self, path: str) -> None:
        if path == "/api/auth/config":
            self.json_response(200, {"emailCode": CLOUD_MODE})
            return
        if path == "/api/privacy":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                row = db.execute("SELECT profile_visibility,posts_visibility,online_visibility FROM privacy_settings WHERE user_id=?", (user["id"],)).fetchone()
            self.json_response(200, {"privacy": dict(row) if row else {"profile_visibility": "members", "posts_visibility": "members", "online_visibility": "friends"}})
            return
        friendship_match = re.fullmatch(r"/api/users/(\d+)/friendship", path)
        if friendship_match:
            user = self.require_user()
            if not user:
                return
            other_id = int(friendship_match.group(1))
            if other_id == user["id"]:
                self.json_response(200, {"status": "self"})
                return
            with connect() as db:
                blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],other_id,other_id,user["id"])).fetchone()
                relation = db.execute("SELECT id,sender_id,recipient_id,status FROM friend_requests WHERE (sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?) ORDER BY CASE status WHEN 'accepted' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END LIMIT 1", (user["id"],other_id,other_id,user["id"])).fetchone()
            if blocked:
                self.json_response(200, {"status": "blocked"})
            elif relation and relation["status"] == "accepted":
                self.json_response(200, {"status": "friends"})
            elif relation and relation["status"] == "pending":
                outgoing = relation["sender_id"] == user["id"]
                self.json_response(200, {"status": "pending_outgoing" if outgoing else "pending_incoming", "request_id": relation["id"]})
            else:
                self.json_response(200, {"status": "none"})
            return
        if path == "/api/blocks":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT u.id user_id,u.display_name,b.created_at FROM user_blocks b JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=? ORDER BY u.display_name", (user["id"],)).fetchall()
            self.json_response(200, {"blocks": [dict(row) for row in rows]})
            return
        if path == "/api/moderation/reports":
            user = self.require_user()
            if not user:
                return
            if not self.is_moderator(user):
                self.fail(403, "Δεν έχεις δικαίωμα πρόσβασης στην εποπτεία.")
                return
            with connect() as db:
                rows = db.execute("SELECT r.id,r.target_type,r.target_id,r.reason,r.details,r.status,r.created_at,reporter.display_name reporter_name FROM reports r JOIN users reporter ON reporter.id=r.reporter_id WHERE r.status='open' ORDER BY r.created_at ASC LIMIT 200").fetchall()
                reports = []
                for row in rows:
                    item = dict(row)
                    if row["target_type"] == "post":
                        target = db.execute("SELECT p.body,u.display_name FROM posts p JOIN users u ON u.id=p.user_id WHERE p.id=?", (row["target_id"],)).fetchone()
                    elif row["target_type"] == "comment":
                        target = db.execute("SELECT c.body,u.display_name FROM comments c JOIN users u ON u.id=c.user_id WHERE c.id=?", (row["target_id"],)).fetchone()
                    else:
                        target = db.execute("SELECT display_name FROM users WHERE id=?", (row["target_id"],)).fetchone()
                    item["target_author"] = target["display_name"] if target else "Μη διαθέσιμο μέλος"
                    item["target_preview"] = (target["body"][:280] if target and row["target_type"] != "user" else "Αναφορά προφίλ")
                    reports.append(item)
            self.json_response(200, {"reports": reports})
            return
        if path == "/api/profile":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                profile = db.execute("SELECT bio,location,created_at FROM profiles WHERE user_id=?", (user["id"],)).fetchone()
                stats = db.execute("SELECT COUNT(*) coin_count, COUNT(DISTINCT collection_name) collection_count FROM coin_items WHERE user_id=?", (user["id"],)).fetchone()
            self.json_response(200, {"profile": dict(user) | {"is_moderator": self.is_moderator(user)} | dict(profile or {}), "stats": dict(stats)})
            return
        if path == "/api/notifications":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT n.id,n.kind,n.target_id,n.created_at,n.read_at,u.id actor_id,u.display_name actor_name FROM notifications n LEFT JOIN users u ON u.id=n.actor_id WHERE n.user_id=? AND (n.actor_id IS NULL OR NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=n.user_id AND b.blocked_id=n.actor_id) OR (b.blocker_id=n.actor_id AND b.blocked_id=n.user_id))) ORDER BY n.created_at DESC,n.id DESC LIMIT 60", (user["id"],)).fetchall()
                unread = db.execute("SELECT COUNT(*) FROM notifications n WHERE n.user_id=? AND n.read_at IS NULL AND (n.actor_id IS NULL OR NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=n.user_id AND b.blocked_id=n.actor_id) OR (b.blocker_id=n.actor_id AND b.blocked_id=n.user_id)))", (user["id"],)).fetchone()[0]
            self.json_response(200, {"notifications": [dict(row) for row in rows], "unread_count": unread})
            return
        if path == "/api/conversations":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT c.id,other.id other_user_id,other.display_name,latest.body last_message,latest.created_at last_message_at,(SELECT COUNT(*) FROM messages unread WHERE unread.conversation_id=c.id AND unread.sender_id<>? AND unread.read_at IS NULL) unread_count FROM conversations c JOIN users other ON other.id=CASE WHEN c.user_a=? THEN c.user_b ELSE c.user_a END LEFT JOIN messages latest ON latest.id=(SELECT MAX(m.id) FROM messages m WHERE m.conversation_id=c.id) WHERE (c.user_a=? OR c.user_b=?) AND EXISTS(SELECT 1 FROM friend_requests fr WHERE fr.status='accepted' AND ((fr.sender_id=? AND fr.recipient_id=other.id) OR (fr.sender_id=other.id AND fr.recipient_id=?))) AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=other.id) OR (b.blocker_id=other.id AND b.blocked_id=?)) ORDER BY COALESCE(latest.created_at,c.created_at) DESC", (user["id"],user["id"],user["id"],user["id"],user["id"],user["id"],user["id"],user["id"])).fetchall()
            self.json_response(200, {"conversations": [dict(row) for row in rows]})
            return
        if path == "/api/explore":
            user = self.require_user()
            if not user:
                return
            query = parse_qs(urlparse(self.path).query).get("q", [""])[0].strip()[:60]
            match = f"%{query}%"
            with connect() as db:
                rows = db.execute("SELECT u.id user_id,u.display_name,p.bio,p.location,ci.collection_name,COUNT(ci.id) coin_count,(SELECT c2.name FROM coin_items c2 WHERE c2.user_id=u.id AND c2.collection_name=ci.collection_name AND c2.visibility='public' ORDER BY c2.created_at DESC LIMIT 1) featured_coin,(SELECT COALESCE(c3.front_image_path,c3.image_path,c3.back_image_path) FROM coin_items c3 WHERE c3.user_id=u.id AND c3.collection_name=ci.collection_name AND c3.visibility='public' ORDER BY c3.created_at DESC LIMIT 1) cover_image FROM coin_items ci JOIN users u ON u.id=ci.user_id LEFT JOIN profiles p ON p.user_id=u.id WHERE ci.visibility='public' AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=?)) AND ((?='' AND ci.user_id=?) OR (?<>'' AND (u.display_name LIKE ? COLLATE NOCASE OR ci.collection_name LIKE ? COLLATE NOCASE OR ci.name LIKE ? COLLATE NOCASE))) GROUP BY u.id,u.display_name,p.bio,p.location,ci.collection_name ORDER BY COUNT(ci.id) DESC,u.display_name LIMIT 60", (user["id"],user["id"],query,user["id"],query,match,match,match)).fetchall()
                rows = [row for row in rows if self.can_view_profile(db, user["id"], row["user_id"])]
            self.json_response(200, {"collections": [dict(row) for row in rows]})
            return
        if path == "/api/me":
            user = self.get_user()
            if not user:
                self.fail(401, "Δεν υπάρχει ενεργή σύνδεση.")
                return
            self.json_response(200, {"user": dict(user) | {"is_moderator": self.is_moderator(user)}})
            return
        post_detail = re.fullmatch(r"/api/posts/(\d+)", path)
        if post_detail:
            viewer = self.require_user()
            if not viewer:
                return
            post_id = int(post_detail.group(1))
            with connect() as db:
                row = db.execute("SELECT posts.id,posts.body,posts.image_path,posts.created_at,users.id user_id,users.display_name,(SELECT COUNT(*) FROM reactions WHERE reactions.post_id=posts.id) likes,(SELECT COUNT(*) FROM comments WHERE comments.post_id=posts.id) comment_count,EXISTS(SELECT 1 FROM reactions WHERE reactions.post_id=posts.id AND reactions.user_id=?) liked FROM posts JOIN users ON users.id=posts.user_id WHERE posts.id=? AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=posts.user_id) OR (b.blocker_id=posts.user_id AND b.blocked_id=?))", (viewer["id"],post_id,viewer["id"],viewer["id"])).fetchone()
                if not row or not self.can_view_profile(db, viewer["id"], row["user_id"]) or not self.can_view_posts(db, viewer["id"], row["user_id"]):
                    self.fail(404, "Η δημοσίευση δεν είναι διαθέσιμη.")
                    return
            self.json_response(200, {"post": dict(row)})
            return
        if path == "/api/posts":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT posts.id, posts.body, posts.image_path, posts.created_at, users.id user_id, users.display_name, (SELECT COUNT(*) FROM reactions WHERE reactions.post_id=posts.id) likes, (SELECT COUNT(*) FROM comments WHERE comments.post_id=posts.id) comment_count, EXISTS(SELECT 1 FROM reactions WHERE reactions.post_id=posts.id AND reactions.user_id=?) liked FROM posts JOIN users ON users.id=posts.user_id WHERE NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=posts.user_id) OR (b.blocker_id=posts.user_id AND b.blocked_id=?)) ORDER BY posts.created_at DESC LIMIT 200", (user["id"],user["id"],user["id"])).fetchall()
                rows = [row for row in rows if self.can_view_profile(db, user["id"], row["user_id"]) and self.can_view_posts(db, user["id"], row["user_id"])][:50]
            self.json_response(200, {"posts": [dict(row) for row in rows]})
            return
        conversation_messages = re.fullmatch(r"/api/conversations/(\d+)/messages", path)
        if conversation_messages:
            user = self.require_user()
            if not user:
                return
            conversation_id = int(conversation_messages.group(1))
            with connect() as db:
                member = db.execute("SELECT user_a,user_b FROM conversations WHERE id=? AND (user_a=? OR user_b=?)", (conversation_id,user["id"],user["id"])).fetchone()
                if not member:
                    self.fail(404, "Η συνομιλία δεν βρέθηκε.")
                    return
                other_id = member["user_b"] if member["user_a"] == user["id"] else member["user_a"]
                blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],other_id,other_id,user["id"])).fetchone()
                friendship = db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (user["id"],other_id,other_id,user["id"])).fetchone()
                if blocked or not friendship:
                    self.fail(404, "Η συνομιλία δεν είναι διαθέσιμη.")
                    return
                db.execute("UPDATE messages SET read_at=? WHERE conversation_id=? AND sender_id<>? AND read_at IS NULL", (int(time.time()),conversation_id,user["id"]))
                db.execute("UPDATE notifications SET read_at=? WHERE user_id=? AND kind='message' AND target_id=? AND read_at IS NULL", (int(time.time()),user["id"],conversation_id))
                rows = db.execute("SELECT m.id,m.sender_id,m.body,m.created_at,u.display_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.conversation_id=? ORDER BY m.id DESC LIMIT 100", (conversation_id,)).fetchall()
            self.json_response(200, {"messages": [dict(row) for row in reversed(rows)]})
            return
        comment_match = re.fullmatch(r"/api/posts/(\d+)/comments", path)
        if comment_match:
            viewer = self.require_user()
            if not viewer:
                return
            post_id = int(comment_match.group(1))
            with connect() as db:
                post_owner = db.execute("SELECT user_id FROM posts WHERE id=?", (post_id,)).fetchone()
                blocked = post_owner and db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (viewer["id"],post_owner["user_id"],post_owner["user_id"],viewer["id"])).fetchone()
                if not post_owner or blocked or not self.can_view_profile(db, viewer["id"], post_owner["user_id"]) or not self.can_view_posts(db, viewer["id"], post_owner["user_id"]):
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                rows = db.execute("SELECT comments.id,comments.post_id,comments.user_id,users.display_name,comments.body,comments.created_at,(SELECT COUNT(*) FROM comment_reactions cr WHERE cr.comment_id=comments.id) likes,EXISTS(SELECT 1 FROM comment_reactions cr WHERE cr.comment_id=comments.id AND cr.user_id=?) liked FROM comments JOIN users ON users.id=comments.user_id WHERE comments.post_id=? AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=comments.user_id) OR (b.blocker_id=comments.user_id AND b.blocked_id=?)) ORDER BY comments.created_at,comments.id", (viewer["id"],post_id,viewer["id"],viewer["id"])).fetchall()
                comments = [dict(row) | {"liked_by": self.visible_comment_likers(db, viewer["id"], row["id"])} for row in rows]
            self.json_response(200, {"comments": comments})
            return
        if path == "/api/coins":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT id,name,country,year,denomination,condition,collection_name,description,visibility,image_path,front_image_path,back_image_path,created_at FROM coin_items WHERE user_id=? ORDER BY created_at DESC", (user["id"],)).fetchall()
            self.json_response(200, {"coins": [dict(row) for row in rows]})
            return
        if path == "/api/collections":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT ci.collection_name, COUNT(*) coin_count FROM coin_items ci WHERE ci.user_id=? GROUP BY ci.collection_name ORDER BY ci.collection_name", (user["id"],)).fetchall()
            self.json_response(200, {"collections": [dict(row) for row in rows]})
            return
        if path == "/api/friends/requests":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT friend_requests.id, users.id user_id, users.display_name, friend_requests.created_at FROM friend_requests JOIN users ON users.id=friend_requests.sender_id WHERE friend_requests.recipient_id=? AND friend_requests.status='pending' ORDER BY friend_requests.created_at DESC", (user["id"],)).fetchall()
            self.json_response(200, {"requests": [dict(row) for row in rows]})
            return
        if path == "/api/friends":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                rows = db.execute("SELECT users.id, users.display_name, users.last_seen, COALESCE(privacy_settings.online_visibility,'friends') online_visibility FROM friend_requests JOIN users ON users.id=CASE WHEN sender_id=? THEN recipient_id ELSE sender_id END LEFT JOIN privacy_settings ON privacy_settings.user_id=users.id WHERE (sender_id=? OR recipient_id=?) AND status='accepted' AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=users.id) OR (b.blocker_id=users.id AND b.blocked_id=?)) ORDER BY users.display_name", (user["id"], user["id"], user["id"], user["id"], user["id"])).fetchall()
            self.json_response(200, {"friends": [dict(row) | {"online": row["online_visibility"] != "hidden" and row["last_seen"] > int(time.time()) - 300} for row in rows]})
            return
        if path == "/api/users":
            user = self.require_user()
            if not user:
                return
            query = parse_qs(urlparse(self.path).query).get("q", [""])[0].strip()
            if len(query) < 2:
                self.json_response(200, {"users": []})
                return
            with connect() as db:
                rows = db.execute("SELECT id,display_name FROM users WHERE id<>? AND display_name LIKE ? COLLATE NOCASE AND NOT EXISTS (SELECT 1 FROM friend_requests fr WHERE ((fr.sender_id=users.id AND fr.recipient_id=?) OR (fr.sender_id=? AND fr.recipient_id=users.id)) AND fr.status IN ('pending','accepted')) AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=users.id) OR (b.blocker_id=users.id AND b.blocked_id=?)) ORDER BY display_name LIMIT 20", (user["id"], f"%{query[:60]}%", user["id"], user["id"], user["id"], user["id"])).fetchall()
            self.json_response(200, {"users": [dict(row) for row in rows]})
            return
        member_collections = re.fullmatch(r"/api/users/(\d+)/collections", path)
        if member_collections:
            viewer = self.require_user()
            if not viewer:
                return
            owner_id = int(member_collections.group(1))
            with connect() as db:
                owner = db.execute("SELECT id,display_name FROM users WHERE id=?", (owner_id,)).fetchone()
                if not owner:
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                if db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (viewer["id"],owner_id,owner_id,viewer["id"])).fetchone():
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                if not self.can_view_profile(db, viewer["id"], owner_id):
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                is_friend = db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (viewer["id"], owner_id, owner_id, viewer["id"])).fetchone() is not None
                rows = db.execute("SELECT ci.collection_name, COUNT(*) coin_count FROM coin_items ci WHERE ci.user_id=? AND (ci.user_id=? OR ci.visibility='public' OR (?=1 AND ci.visibility='friends')) GROUP BY ci.collection_name ORDER BY ci.collection_name", (owner_id, viewer["id"], int(is_friend))).fetchall()
            self.json_response(200, {"user": dict(owner), "collections": [dict(row) for row in rows]})
            return
        member_profile = re.fullmatch(r"/api/users/(\d+)/profile", path)
        if member_profile:
            viewer = self.require_user()
            if not viewer:
                return
            member_id = int(member_profile.group(1))
            with connect() as db:
                if db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (viewer["id"],member_id,member_id,viewer["id"])).fetchone():
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                if not self.can_view_profile(db, viewer["id"], member_id):
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                row = db.execute("SELECT u.id,u.display_name,p.bio,p.location,u.created_at member_since,(SELECT COUNT(DISTINCT ci.collection_name) FROM coin_items ci WHERE ci.user_id=u.id AND (ci.visibility='public' OR (ci.visibility='friends' AND EXISTS(SELECT 1 FROM friend_requests fr WHERE fr.status='accepted' AND ((fr.sender_id=u.id AND fr.recipient_id=?) OR (fr.sender_id=? AND fr.recipient_id=u.id)))))) shared_collection_count FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE u.id=?", (viewer["id"], viewer["id"], member_id)).fetchone()
            if not row:
                self.fail(404, "Το μέλος δεν βρέθηκε.")
                return
            self.json_response(200, {"profile": dict(row)})
            return
        member_coins = re.fullmatch(r"/api/users/(\d+)/coins", path)
        if member_coins:
            viewer = self.require_user()
            if not viewer:
                return
            owner_id = int(member_coins.group(1))
            collection_name = parse_qs(urlparse(self.path).query).get("collection", [""])[0]
            with connect() as db:
                if db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (viewer["id"],owner_id,owner_id,viewer["id"])).fetchone():
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                if not self.can_view_profile(db, viewer["id"], owner_id):
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                owner = db.execute("SELECT id,display_name FROM users WHERE id=?", (owner_id,)).fetchone()
                if not owner:
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                is_friend = db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (viewer["id"], owner_id, owner_id, viewer["id"])).fetchone() is not None
                rows = db.execute("SELECT ci.id,ci.name,ci.country,ci.year,ci.denomination,ci.condition,ci.collection_name,ci.description,ci.visibility,ci.image_path,ci.front_image_path,ci.back_image_path,ci.created_at FROM coin_items ci WHERE ci.user_id=? AND ci.collection_name=? AND (ci.user_id=? OR ci.visibility='public' OR (?=1 AND ci.visibility='friends')) ORDER BY ci.created_at DESC", (owner_id, collection_name, viewer["id"], int(is_friend))).fetchall()
            if not rows:
                self.json_response(200, {"user": dict(owner), "coins": []})
                return
            self.json_response(200, {"user": dict(owner), "coins": [dict(row) for row in rows]})
            return
        self.fail(404, "Δεν βρέθηκε η υπηρεσία.")

    def api_post(self, path: str) -> None:
        try:
            data = self.read_json()
        except ValueError as exc:
            self.fail(400, str(exc))
            return
        if CLOUD_MODE and path in {"/api/auth/code", "/api/auth/verify"}:
            self.email_code_auth(path, data)
            return
        if CLOUD_MODE and path in {
            "/api/register", "/api/login", "/api/request-verification", "/api/request-password-reset",
            "/api/complete-email-verification", "/api/complete-password-reset",
        }:
            self.fail(404, "Δεν βρέθηκε η υπηρεσία.")
            return
        if path in ("/api/register", "/api/login"):
            if self.rate_limited():
                self.fail(429, "Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.")
                return
            self.auth(path, data)
            return
        if path in {"/api/request-verification", "/api/request-password-reset"}:
            limited = self.rate_limited()
            email = data.get("email")
            generic = "Αν υπάρχει κατάλληλος λογαριασμός, θα σταλεί σύνδεσμος. Στην τοπική λειτουργία, έλεγξε και το παράθυρο PowerShell του server."
            if limited or not isinstance(email, str) or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email.strip()):
                self.json_response(200, {"ok": True, "message": generic})
                return
            email = email.strip().lower()
            purpose = "verify_email" if path == "/api/request-verification" else "password_reset"
            with connect() as db:
                user_row = db.execute("SELECT id,email_verified FROM users WHERE email=?", (email,)).fetchone()
            should_send = bool(user_row and ((purpose == "verify_email" and not user_row["email_verified"]) or (purpose == "password_reset" and user_row["email_verified"])))
            if should_send:
                token = create_account_token(user_row["id"], purpose)
                try:
                    send_account_link(email, purpose, token)
                except (OSError, smtplib.SMTPException, RuntimeError) as exc:
                    with connect() as db:
                        db.execute("DELETE FROM account_tokens WHERE user_id=? AND purpose=?", (user_row["id"],purpose))
                    print(f"[Coinbook] Δεν ήταν δυνατή η αποστολή email ({type(exc).__name__}).")
            self.json_response(200, {"ok": True, "message": generic})
            return
        if path == "/api/complete-email-verification":
            token = data.get("token")
            if not isinstance(token, str) or not 30 <= len(token) <= 100:
                self.fail(400, "Ο σύνδεσμος είναι άκυρος ή έχει λήξει. Ζήτησε νέο σύνδεσμο επιβεβαίωσης.")
                return
            token_hash = hashlib.sha256(token.encode("ascii", errors="ignore")).digest()
            now = int(time.time())
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                account_token = db.execute("SELECT user_id FROM account_tokens WHERE token_hash=? AND purpose='verify_email' AND expires_at>?", (token_hash,now)).fetchone()
                if account_token:
                    db.execute("UPDATE users SET email_verified=1 WHERE id=?", (account_token["user_id"],))
                    db.execute("DELETE FROM account_tokens WHERE user_id=? AND purpose='verify_email'", (account_token["user_id"],))
            if not account_token:
                self.fail(400, "Ο σύνδεσμος είναι άκυρος ή έχει λήξει. Ζήτησε νέο σύνδεσμο επιβεβαίωσης.")
                return
            self.json_response(200, {"ok": True, "message": "Το email επιβεβαιώθηκε. Μπορείς τώρα να συνδεθείς."})
            return
        if path == "/api/complete-password-reset":
            token, password = data.get("token"), data.get("password")
            if not isinstance(password, str) or len(password) < 12 or len(password) > 128:
                self.fail(400, "Ο νέος κωδικός πρέπει να έχει 12 έως 128 χαρακτήρες.")
                return
            if not isinstance(token, str) or not 30 <= len(token) <= 100:
                self.fail(400, "Ο σύνδεσμος είναι άκυρος ή έχει λήξει. Ζήτησε νέα ανάκτηση κωδικού.")
                return
            token_hash = hashlib.sha256(token.encode("ascii", errors="ignore")).digest()
            salt = secrets.token_bytes(16)
            digest = password_digest(password, salt)
            now = int(time.time())
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                account_token = db.execute("SELECT user_id FROM account_tokens WHERE token_hash=? AND purpose='password_reset' AND expires_at>?", (token_hash,now)).fetchone()
                if account_token:
                    db.execute("UPDATE users SET password_hash=?,password_salt=? WHERE id=?", (digest,salt,account_token["user_id"]))
                    db.execute("DELETE FROM sessions WHERE user_id=?", (account_token["user_id"],))
                    db.execute("DELETE FROM account_tokens WHERE user_id=? AND purpose='password_reset'", (account_token["user_id"],))
            if not account_token:
                self.fail(400, "Ο σύνδεσμος είναι άκυρος ή έχει λήξει. Ζήτησε νέα ανάκτηση κωδικού.")
                return
            self.json_response(200, {"ok": True, "message": "Ο κωδικός άλλαξε. Συνδέσου με τον νέο κωδικό σου."})
            return
        if path == "/api/privacy":
            user = self.require_user()
            if not user:
                return
            profile_visibility = data.get("profile_visibility")
            posts_visibility = data.get("posts_visibility")
            online_visibility = data.get("online_visibility")
            if not isinstance(profile_visibility, str) or profile_visibility not in {"members", "friends", "private"} or not isinstance(posts_visibility, str) or posts_visibility not in {"members", "friends"} or not isinstance(online_visibility, str) or online_visibility not in {"friends", "hidden"}:
                self.fail(400, "Έλεγξε τις επιλογές απορρήτου και προσπάθησε ξανά.")
                return
            with connect() as db:
                db.execute("INSERT INTO privacy_settings(user_id,profile_visibility,posts_visibility,online_visibility,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET profile_visibility=excluded.profile_visibility,posts_visibility=excluded.posts_visibility,online_visibility=excluded.online_visibility,updated_at=excluded.updated_at", (user["id"],profile_visibility,posts_visibility,online_visibility,int(time.time())))
            self.json_response(200, {"privacy": {"profile_visibility": profile_visibility, "posts_visibility": posts_visibility, "online_visibility": online_visibility}})
            return
        if path == "/api/reports":
            user = self.require_user()
            if not user:
                return
            target_type, target_id = data.get("target_type"), data.get("target_id")
            reason, details = data.get("reason"), data.get("details", "")
            valid_reasons = {"scam", "harassment", "spam", "other"}
            if not isinstance(target_type, str) or target_type not in {"post", "comment", "user"} or type(target_id) is not int or target_id < 1:
                self.fail(400, "Το περιεχόμενο προς αναφορά δεν είναι έγκυρο.")
                return
            if not isinstance(reason, str) or reason not in valid_reasons or not isinstance(details, str) or len(details.strip()) > 500:
                self.fail(400, "Επίλεξε λόγο αναφοράς και γράψε έως 500 χαρακτήρες.")
                return
            with connect() as db:
                if target_type == "post":
                    target = db.execute("SELECT user_id FROM posts WHERE id=?", (target_id,)).fetchone()
                elif target_type == "comment":
                    target = db.execute("SELECT user_id FROM comments WHERE id=?", (target_id,)).fetchone()
                else:
                    target = db.execute("SELECT id user_id FROM users WHERE id=?", (target_id,)).fetchone()
                if not target:
                    self.fail(404, "Το περιεχόμενο δεν βρέθηκε.")
                    return
                if target["user_id"] == user["id"]:
                    self.fail(400, "Δεν μπορείς να αναφέρεις δικό σου περιεχόμενο.")
                    return
                duplicate = db.execute("SELECT 1 FROM reports WHERE reporter_id=? AND target_type=? AND target_id=? AND status='open'", (user["id"],target_type,target_id)).fetchone()
                if duplicate:
                    self.fail(409, "Έχεις ήδη αναφέρει αυτό το περιεχόμενο.")
                    return
                cursor = db.execute("INSERT INTO reports(reporter_id,target_type,target_id,reason,details,created_at) VALUES(?,?,?,?,?,?)", (user["id"],target_type,target_id,reason,details.strip(),int(time.time())))
            self.json_response(201, {"ok": True, "report_id": cursor.lastrowid})
            return
        if path == "/api/blocks":
            user = self.require_user()
            if not user:
                return
            try:
                blocked_id = int(data.get("user_id"))
            except (TypeError, ValueError):
                self.fail(400, "Επίλεξε έγκυρο μέλος για αποκλεισμό.")
                return
            if blocked_id == user["id"]:
                self.fail(400, "Δεν μπορείς να αποκλείσεις τον εαυτό σου.")
                return
            with connect() as db:
                if not db.execute("SELECT 1 FROM users WHERE id=?", (blocked_id,)).fetchone():
                    self.fail(404, "Το μέλος δεν βρέθηκε.")
                    return
                db.execute("INSERT OR IGNORE INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)", (user["id"],blocked_id,int(time.time())))
                # Keep accepted friendships in place: the block hides them from
                # both users, and removing the block makes the friendship visible again.
                db.execute("DELETE FROM friend_requests WHERE status='pending' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (user["id"],blocked_id,blocked_id,user["id"]))
            self.json_response(200, {"ok": True})
            return
        moderation_match = re.fullmatch(r"/api/moderation/reports/(\d+)", path)
        if moderation_match:
            user = self.require_user()
            if not user:
                return
            if not self.is_moderator(user):
                self.fail(403, "Δεν έχεις δικαίωμα εποπτείας.")
                return
            status = data.get("status")
            if not isinstance(status, str) or status not in {"resolved", "dismissed"}:
                self.fail(400, "Επίλεξε έγκυρη ενέργεια για την αναφορά.")
                return
            with connect() as db:
                cursor = db.execute("UPDATE reports SET status=?,handled_by=?,handled_at=? WHERE id=? AND status='open'", (status,user["id"],int(time.time()),int(moderation_match.group(1))))
            if cursor.rowcount == 0:
                self.fail(404, "Η αναφορά δεν βρέθηκε ή έχει ήδη εξεταστεί.")
                return
            self.json_response(200, {"ok": True})
            return
        if path == "/api/profile":
            user = self.require_user()
            if not user:
                return
            display_name = data.get("display_name")
            bio = data.get("bio", "")
            location = data.get("location", "")
            if not isinstance(display_name, str) or not (2 <= len(display_name.strip()) <= 60):
                self.fail(400, "Το όνομα πρέπει να έχει 2 έως 60 χαρακτήρες.")
                return
            if not isinstance(bio, str) or len(bio.strip()) > 280:
                self.fail(400, "Η περιγραφή μπορεί να έχει έως 280 χαρακτήρες.")
                return
            if not isinstance(location, str) or len(location.strip()) > 80:
                self.fail(400, "Η τοποθεσία μπορεί να έχει έως 80 χαρακτήρες.")
                return
            with connect() as db:
                db.execute("UPDATE users SET display_name=? WHERE id=?", (display_name.strip(), user["id"]))
                db.execute("UPDATE profiles SET bio=?,location=? WHERE user_id=?", (bio.strip(), location.strip(), user["id"]))
            self.json_response(200, {"profile": self.user_public(user["id"]) | {"bio": bio.strip(), "location": location.strip()}})
            return
        if path == "/api/notifications/read":
            user = self.require_user()
            if not user:
                return
            with connect() as db:
                db.execute("UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL", (int(time.time()),user["id"]))
            self.json_response(200, {"ok": True})
            return
        if path == "/api/conversations":
            user = self.require_user()
            if not user:
                return
            try:
                friend_id = int(data.get("user_id"))
            except (TypeError, ValueError):
                self.fail(400, "Επίλεξε φίλο για τη συνομιλία.")
                return
            if friend_id == user["id"]:
                self.fail(400, "Δεν μπορείς να ξεκινήσεις συνομιλία με τον εαυτό σου.")
                return
            low_id, high_id = sorted((user["id"], friend_id))
            with connect() as db:
                friendship = db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (user["id"],friend_id,friend_id,user["id"])).fetchone()
                blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],friend_id,friend_id,user["id"])).fetchone()
                if not friendship or blocked:
                    self.fail(403, "Μπορείς να στείλεις μήνυμα μόνο σε φίλο.")
                    return
                db.execute("INSERT INTO conversations(user_a,user_b,created_at) VALUES(?,?,?) ON CONFLICT(user_a,user_b) DO NOTHING", (low_id,high_id,int(time.time())))
                conversation = db.execute("SELECT id FROM conversations WHERE user_a=? AND user_b=?", (low_id,high_id)).fetchone()
            self.json_response(200, {"conversation_id": conversation["id"]})
            return
        message_match = re.fullmatch(r"/api/conversations/(\d+)/messages", path)
        if message_match:
            user = self.require_user()
            if not user:
                return
            body = data.get("body")
            if not isinstance(body, str) or not (1 <= len(body.strip()) <= 2000):
                self.fail(400, "Το μήνυμα πρέπει να έχει 1 έως 2000 χαρακτήρες.")
                return
            conversation_id = int(message_match.group(1))
            now = int(time.time())
            with connect() as db:
                conversation = db.execute("SELECT user_a,user_b FROM conversations WHERE id=? AND (user_a=? OR user_b=?)", (conversation_id,user["id"],user["id"])).fetchone()
                if not conversation:
                    self.fail(404, "Η συνομιλία δεν βρέθηκε.")
                    return
                recipient_id = conversation["user_b"] if conversation["user_a"] == user["id"] else conversation["user_a"]
                blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],recipient_id,recipient_id,user["id"])).fetchone()
                friendship = db.execute("SELECT 1 FROM friend_requests WHERE status='accepted' AND ((sender_id=? AND recipient_id=?) OR (sender_id=? AND recipient_id=?))", (user["id"],recipient_id,recipient_id,user["id"])).fetchone()
                if blocked or not friendship:
                    self.fail(404, "Η συνομιλία δεν είναι διαθέσιμη.")
                    return
                cursor = db.execute("INSERT INTO messages(conversation_id,sender_id,body,created_at) VALUES(?,?,?,?)", (conversation_id,user["id"],body.strip(),now))
                db.execute("INSERT INTO notifications(user_id,actor_id,kind,target_id,created_at) VALUES(?,?,'message',?,?)", (recipient_id,user["id"],conversation_id,now))
                message = db.execute("SELECT m.id,m.sender_id,m.body,m.created_at,u.display_name FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.id=?", (cursor.lastrowid,)).fetchone()
            self.json_response(201, {"message": dict(message)})
            return
        if path == "/api/collections/delete":
            user = self.require_user()
            if not user:
                return
            collection_name = data.get("collection_name")
            if not isinstance(collection_name, str) or not (1 <= len(collection_name.strip()) <= 60):
                self.fail(400, "Επίλεξε μια έγκυρη συλλογή.")
                return
            collection_name = collection_name.strip()
            if collection_name.casefold() == "χωρίς κατηγορία":
                self.fail(400, "Η συλλογή «Χωρίς κατηγορία» δεν μπορεί να διαγραφεί.")
                return
            with connect() as db:
                count = db.execute("SELECT COUNT(*) FROM coin_items WHERE user_id=? AND collection_name=?", (user["id"],collection_name)).fetchone()[0]
                if count == 0:
                    self.fail(404, "Δεν βρέθηκε η συλλογή ή δεν περιέχει νομίσματα.")
                    return
                db.execute("UPDATE coin_items SET collection_name='Χωρίς κατηγορία' WHERE user_id=? AND collection_name=?", (user["id"],collection_name))
                db.execute("DELETE FROM collection_visibility WHERE user_id=? AND collection_name=?", (user["id"],collection_name))
            self.json_response(200, {"ok": True, "moved_coin_count": count})
            return
        post_edit = re.fullmatch(r"/api/posts/(\d+)/edit", path)
        if post_edit:
            user = self.require_user()
            if not user:
                return
            body = data.get("body")
            if not isinstance(body, str) or len(body.strip()) > 600:
                self.fail(400, "Το κείμενο μπορεί να έχει έως 600 χαρακτήρες.")
                return
            post_id = int(post_edit.group(1))
            with connect() as db:
                post = db.execute("SELECT image_path FROM posts WHERE id=? AND user_id=?", (post_id,user["id"])).fetchone()
                if not post:
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                if not body.strip() and not post["image_path"]:
                    self.fail(400, "Η δημοσίευση χρειάζεται κείμενο ή φωτογραφία.")
                    return
                db.execute("UPDATE posts SET body=? WHERE id=? AND user_id=?", (body.strip() or " ",post_id,user["id"]))
            self.json_response(200, {"ok": True})
            return
        post_delete = re.fullmatch(r"/api/posts/(\d+)/delete", path)
        if post_delete:
            user = self.require_user()
            if not user:
                return
            post_id = int(post_delete.group(1))
            with connect() as db:
                post = db.execute("SELECT user_id,image_path FROM posts WHERE id=?", (post_id,)).fetchone()
                if not post or post["user_id"] != user["id"]:
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                db.execute("DELETE FROM posts WHERE id=? AND user_id=?", (post_id,user["id"]))
                db.execute("DELETE FROM notifications WHERE kind='comment' AND target_id=?", (post_id,))
                image_path = post["image_path"]
            self.delete_media_if_unreferenced(image_path)
            self.json_response(200, {"ok": True})
            return
        comment_delete = re.fullmatch(r"/api/comments/(\d+)/delete", path)
        if comment_delete:
            user = self.require_user()
            if not user:
                return
            comment_id = int(comment_delete.group(1))
            with connect() as db:
                comment = db.execute("SELECT id,post_id FROM comments WHERE id=? AND user_id=?", (comment_id,user["id"])).fetchone()
                if not comment:
                    self.fail(404, "Το σχόλιο δεν βρέθηκε.")
                    return
                db.execute("DELETE FROM comments WHERE id=? AND user_id=?", (comment_id,user["id"]))
                count = db.execute("SELECT COUNT(*) FROM comments WHERE post_id=?", (comment["post_id"],)).fetchone()[0]
            self.json_response(200, {"ok": True, "post_id": comment["post_id"], "comment_count": count})
            return
        if path == "/api/posts":
            user = self.require_user()
            if not user:
                return
            body = data.get("body")
            image_data = data.get("image_data", "")
            if not isinstance(body, str) or len(body.strip()) > 600 or (not body.strip() and not image_data):
                self.fail(400, "Γράψε έως 600 χαρακτήρες ή πρόσθεσε φωτογραφία.")
                return
            now = int(time.time())
            saved_image = None
            try:
                if image_data:
                    saved_image = f"/media/{self.decode_and_store_image(image_data)}"
                with connect() as db:
                    cursor = db.execute("INSERT INTO posts(user_id,body,image_path,created_at) VALUES(?,?,?,?)", (user["id"], body.strip() or " ", saved_image, now))
                    post = db.execute("SELECT posts.id, posts.body, posts.image_path, posts.created_at, users.id user_id, users.display_name, 0 likes, 0 comment_count, 0 liked FROM posts JOIN users ON users.id=posts.user_id WHERE posts.id=?", (cursor.lastrowid,)).fetchone()
            except (ValueError, OSError) as exc:
                self.delete_media_if_unreferenced(saved_image)
                self.fail(400, str(exc) or "Η δημοσίευση δεν αποθηκεύτηκε.")
                return
            except Exception:
                self.delete_media_if_unreferenced(saved_image)
                self.fail(500, "Δεν ήταν δυνατή η αποθήκευση της δημοσίευσης.")
                return
            self.json_response(201, {"post": dict(post)})
            return
        comment_match = re.fullmatch(r"/api/posts/(\d+)/comments", path)
        if comment_match:
            user = self.require_user()
            if not user:
                return
            body = data.get("body")
            if not isinstance(body, str) or not (1 <= len(body.strip()) <= 500):
                self.fail(400, "Το σχόλιο πρέπει να έχει 1 έως 500 χαρακτήρες.")
                return
            post_id = int(comment_match.group(1))
            now = int(time.time())
            with connect() as db:
                post_owner = db.execute("SELECT user_id FROM posts WHERE id=?", (post_id,)).fetchone()
                if not post_owner:
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                if db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],post_owner["user_id"],post_owner["user_id"],user["id"])).fetchone():
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                if not self.can_view_profile(db, user["id"], post_owner["user_id"]) or not self.can_view_posts(db, user["id"], post_owner["user_id"]):
                    self.fail(404, "Η δημοσίευση δεν βρέθηκε.")
                    return
                cursor = db.execute("INSERT INTO comments(post_id,user_id,body,created_at) VALUES(?,?,?,?)", (post_id, user["id"], body.strip(), now))
                comment = db.execute("SELECT comments.id,comments.post_id,comments.user_id,users.display_name,comments.body,comments.created_at FROM comments JOIN users ON users.id=comments.user_id WHERE comments.id=?", (cursor.lastrowid,)).fetchone()
                count = db.execute("SELECT COUNT(*) FROM comments WHERE post_id=?", (post_id,)).fetchone()[0]
                if post_owner["user_id"] != user["id"]:
                    db.execute("INSERT INTO notifications(user_id,actor_id,kind,target_id,created_at) VALUES(?,?,'comment',?,?)", (post_owner["user_id"],user["id"],post_id,now))
            self.json_response(201, {"comment": dict(comment), "comment_count": count})
            return
        if path == "/api/coins":
            user = self.require_user()
            if not user:
                return
            name = data.get("name")
            country = data.get("country")
            denomination = data.get("denomination")
            condition = data.get("condition")
            collection_name = data.get("collection_name", "Χωρίς κατηγορία")
            description = data.get("description", "")
            year_value = data.get("year", "")
            front_image_data = data.get("front_image_data", data.get("image_data", ""))
            back_image_data = data.get("back_image_data", "")
            if not isinstance(name, str) or not (1 <= len(name.strip()) <= 80):
                self.fail(400, "Το όνομα του νομίσματος πρέπει να έχει έως 80 χαρακτήρες.")
                return
            if not isinstance(country, str) or not (1 <= len(country.strip()) <= 60):
                self.fail(400, "Συμπλήρωσε χώρα ή περιοχή, έως 60 χαρακτήρες.")
                return
            if not isinstance(denomination, str) or not (1 <= len(denomination.strip()) <= 40):
                self.fail(400, "Συμπλήρωσε την ονομαστική αξία, έως 40 χαρακτήρες.")
                return
            allowed_conditions = {"Ακυκλοφόρητο", "Εξαιρετικό", "Πολύ καλό", "Καλό", "Μέτριο"}
            if not isinstance(condition, str) or condition not in allowed_conditions:
                self.fail(400, "Επίλεξε κατάσταση νομίσματος από τη λίστα.")
                return
            if not isinstance(collection_name, str) or not (1 <= len(collection_name.strip()) <= 60):
                self.fail(400, "Το όνομα της συλλογής πρέπει να έχει έως 60 χαρακτήρες.")
                return
            if not isinstance(description, str) or len(description.strip()) > 600:
                self.fail(400, "Η περιγραφή μπορεί να έχει έως 600 χαρακτήρες.")
                return
            try:
                year = None if year_value in (None, "") else int(year_value)
                if year is not None and not (-5000 <= year <= 2200):
                    raise ValueError
            except (ValueError, TypeError):
                self.fail(400, "Το έτος πρέπει να είναι από -5000 έως 2200.")
                return
            image_filenames = []
            image_paths = {"front": None, "back": None}
            try:
                for side, image_data in (("front", front_image_data), ("back", back_image_data)):
                    if image_data:
                        image_filename = self.decode_and_store_image(image_data)
                        image_filenames.append(image_filename)
                        image_paths[side] = f"/media/{image_filename}"
            except (binascii.Error, ValueError) as exc:
                for filename in image_filenames:
                    delete_media_file(filename)
                self.fail(400, str(exc) or "Η φωτογραφία δεν είναι έγκυρη.")
                return
            now = int(time.time())
            try:
                with connect() as db:
                    cursor = db.execute("INSERT INTO coin_items(user_id,name,country,year,denomination,condition,collection_name,description,image_path,front_image_path,back_image_path,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", (user["id"], name.strip(), country.strip(), year, denomination.strip(), condition, collection_name.strip(), description.strip(), image_paths["front"], image_paths["front"], image_paths["back"], now))
                    db.execute("INSERT INTO collection_visibility(user_id,collection_name,visibility,updated_at) VALUES(?,?,'private',?) ON CONFLICT(user_id,collection_name) DO NOTHING", (user["id"], collection_name.strip(), now))
                    coin = db.execute("SELECT id,name,country,year,denomination,condition,collection_name,description,visibility,image_path,front_image_path,back_image_path,created_at FROM coin_items WHERE id=?", (cursor.lastrowid,)).fetchone()
            except sqlite3.Error:
                for filename in image_filenames:
                    delete_media_file(filename)
                raise
            self.json_response(201, {"coin": dict(coin)})
            return
        coin_edit_match = re.fullmatch(r"/api/coins/(\d+)", path)
        if coin_edit_match:
            user = self.require_user()
            if not user:
                return
            coin_id = int(coin_edit_match.group(1))
            name, country = data.get("name"), data.get("country")
            denomination, condition = data.get("denomination"), data.get("condition")
            collection_name, description = data.get("collection_name"), data.get("description", "")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                self.fail(400, "Το όνομα του νομίσματος πρέπει να έχει έως 80 χαρακτήρες.")
                return
            if not isinstance(country, str) or not 1 <= len(country.strip()) <= 60:
                self.fail(400, "Συμπλήρωσε χώρα ή περιοχή, έως 60 χαρακτήρες.")
                return
            if not isinstance(denomination, str) or not 1 <= len(denomination.strip()) <= 40:
                self.fail(400, "Συμπλήρωσε την ονομαστική αξία, έως 40 χαρακτήρες.")
                return
            if not isinstance(condition, str) or condition not in {"Ακυκλοφόρητο", "Εξαιρετικό", "Πολύ καλό", "Καλό", "Μέτριο"}:
                self.fail(400, "Επίλεξε κατάσταση νομίσματος από τη λίστα.")
                return
            if not isinstance(collection_name, str) or not 1 <= len(collection_name.strip()) <= 60:
                self.fail(400, "Το όνομα της συλλογής πρέπει να έχει έως 60 χαρακτήρες.")
                return
            if not isinstance(description, str) or len(description.strip()) > 600:
                self.fail(400, "Η περιγραφή μπορεί να έχει έως 600 χαρακτήρες.")
                return
            try:
                year_value = data.get("year", "")
                year = None if year_value in (None, "") else int(year_value)
                if year is not None and not -5000 <= year <= 2200:
                    raise ValueError
            except (TypeError, ValueError):
                self.fail(400, "Το έτος πρέπει να είναι από -5000 έως 2200.")
                return
            new_images: dict[str, str] = {}
            try:
                for side, key in (("front", "front_image_data"), ("back", "back_image_data")):
                    if data.get(key):
                        new_images[side] = f"/media/{self.decode_and_store_image(data[key])}"
            except (binascii.Error, ValueError) as exc:
                for image_path in new_images.values():
                    delete_media_file(Path(image_path).name)
                self.fail(400, str(exc) or "Η φωτογραφία δεν είναι έγκυρη.")
                return
            with connect() as db:
                old = db.execute("SELECT image_path,front_image_path,back_image_path FROM coin_items WHERE id=? AND user_id=?", (coin_id,user["id"])).fetchone()
                if not old:
                    for image_path in new_images.values():
                        delete_media_file(Path(image_path).name)
                    self.fail(404, "Το νόμισμα δεν βρέθηκε στη συλλογή σου.")
                    return
                front_path = new_images.get("front", old["front_image_path"] or old["image_path"])
                back_path = new_images.get("back", old["back_image_path"])
                db.execute("UPDATE coin_items SET name=?,country=?,year=?,denomination=?,condition=?,collection_name=?,description=?,image_path=?,front_image_path=?,back_image_path=? WHERE id=? AND user_id=?", (name.strip(),country.strip(),year,denomination.strip(),condition,collection_name.strip(),description.strip(),front_path,front_path,back_path,coin_id,user["id"]))
            self.json_response(200, {"ok": True, "coin_id": coin_id})
            return
        coin_visibility_match = re.fullmatch(r"/api/coins/(\d+)/visibility", path)
        if coin_visibility_match:
            user = self.require_user()
            if not user:
                return
            visibility = data.get("visibility")
            if not isinstance(visibility, str) or visibility not in {"private", "friends", "public"}:
                self.fail(400, "Επίλεξε έγκυρη ρύθμιση ορατότητας.")
                return
            coin_id = int(coin_visibility_match.group(1))
            with connect() as db:
                cursor = db.execute("UPDATE coin_items SET visibility=? WHERE id=? AND user_id=?", (visibility,coin_id,user["id"]))
            if cursor.rowcount == 0:
                self.fail(404, "Το νόμισμα δεν βρέθηκε στη συλλογή σου.")
                return
            self.json_response(200, {"coin_id": coin_id, "visibility": visibility})
            return
        if path == "/api/collections/visibility":
            user = self.require_user()
            if not user:
                return
            collection_name = data.get("collection_name")
            visibility = data.get("visibility")
            if not isinstance(collection_name, str) or not (1 <= len(collection_name.strip()) <= 60):
                self.fail(400, "Συμπλήρωσε όνομα συλλογής.")
                return
            if not isinstance(visibility, str) or visibility not in {"private", "friends", "public"}:
                self.fail(400, "Επίλεξε έγκυρη ρύθμιση ορατότητας.")
                return
            with connect() as db:
                exists = db.execute("SELECT 1 FROM coin_items WHERE user_id=? AND collection_name=? LIMIT 1", (user["id"], collection_name.strip())).fetchone()
                if not exists:
                    self.fail(404, "Δεν βρέθηκε αυτή η συλλογή.")
                    return
                db.execute("INSERT INTO collection_visibility(user_id,collection_name,visibility,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id,collection_name) DO UPDATE SET visibility=excluded.visibility,updated_at=excluded.updated_at", (user["id"], collection_name.strip(), visibility, int(time.time())))
            self.json_response(200, {"collection_name": collection_name.strip(), "visibility": visibility})
            return
        photo_match = re.fullmatch(r"/api/coins/(\d+)/photo/(front|back)", path)
        if photo_match:
            user = self.require_user()
            if not user:
                return
            try:
                filename = self.decode_and_store_image(data.get("image_data"))
            except (binascii.Error, ValueError) as exc:
                self.fail(400, str(exc) or "Η φωτογραφία δεν είναι έγκυρη.")
                return
            new_path = f"/media/{filename}"
            side = photo_match.group(2)
            column = "front_image_path" if side == "front" else "back_image_path"
            try:
                with connect() as db:
                    coin = db.execute("SELECT image_path,front_image_path,back_image_path FROM coin_items WHERE id=? AND user_id=?", (int(photo_match.group(1)), user["id"])).fetchone()
                    if not coin:
                        delete_media_file(filename)
                        self.fail(404, "Το νόμισμα δεν βρέθηκε στη συλλογή σου.")
                        return
                    if side == "front":
                        db.execute("UPDATE coin_items SET image_path=?,front_image_path=? WHERE id=? AND user_id=?", (new_path, new_path, int(photo_match.group(1)), user["id"]))
                    else:
                        db.execute("UPDATE coin_items SET back_image_path=? WHERE id=? AND user_id=?", (new_path, int(photo_match.group(1)), user["id"]))
            except sqlite3.Error:
                delete_media_file(filename)
                raise
            previous_path = coin[column] or (coin["image_path"] if side == "front" else None)
            if previous_path and previous_path != new_path:
                previous = Path(previous_path).name
                if re.fullmatch(r"[A-Za-z0-9_-]{32}\.jpg", previous):
                    self.delete_media_if_unreferenced(previous_path)
            self.json_response(200, {"image_path": new_path, "side": side})
            return
        comment_reaction = re.fullmatch(r"/api/comments/(\d+)/reaction", path)
        if comment_reaction:
            user = self.require_user()
            if not user:
                return
            comment_id = int(comment_reaction.group(1))
            with connect() as db:
                target = db.execute("SELECT c.post_id,c.user_id comment_owner,p.user_id post_owner FROM comments c JOIN posts p ON p.id=c.post_id WHERE c.id=?", (comment_id,)).fetchone()
                if not target:
                    self.fail(404, "Το σχόλιο δεν είναι διαθέσιμο.")
                    return
                blocked = db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],target["post_owner"],target["post_owner"],user["id"],user["id"],target["comment_owner"],target["comment_owner"],user["id"])).fetchone()
                if blocked or not self.can_view_profile(db, user["id"], target["post_owner"]) or not self.can_view_posts(db, user["id"], target["post_owner"]):
                    self.fail(404, "Το σχόλιο δεν είναι διαθέσιμο.")
                    return
                exists = db.execute("SELECT 1 FROM comment_reactions WHERE comment_id=? AND user_id=?", (comment_id,user["id"])).fetchone()
                if exists:
                    db.execute("DELETE FROM comment_reactions WHERE comment_id=? AND user_id=?", (comment_id,user["id"]))
                    liked = False
                else:
                    db.execute("INSERT INTO comment_reactions(comment_id,user_id,created_at) VALUES(?,?,?)", (comment_id,user["id"],int(time.time())))
                    liked = True
                count = db.execute("SELECT COUNT(*) FROM comment_reactions WHERE comment_id=?", (comment_id,)).fetchone()[0]
                liked_by = self.visible_comment_likers(db, user["id"], comment_id)
            self.json_response(200, {"liked": liked, "likes": count, "liked_by": liked_by})
            return
        if path.startswith("/api/posts/") and path.endswith("/reaction"):
            user = self.require_user()
            if not user:
                return
            match = re.fullmatch(r"/api/posts/(\d+)/reaction", path)
            if not match:
                self.fail(404, "Δεν βρέθηκε η ανάρτηση.")
                return
            post_id = int(match.group(1))
            with connect() as db:
                post_owner = db.execute("SELECT user_id FROM posts WHERE id=?", (post_id,)).fetchone()
                if not post_owner or db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],post_owner["user_id"],post_owner["user_id"],user["id"])).fetchone():
                    self.fail(404, "Δεν βρέθηκε η ανάρτηση.")
                    return
                if not self.can_view_profile(db, user["id"], post_owner["user_id"]) or not self.can_view_posts(db, user["id"], post_owner["user_id"]):
                    self.fail(404, "Δεν βρέθηκε η ανάρτηση.")
                    return
                exists = db.execute("SELECT 1 FROM reactions WHERE user_id=? AND post_id=?", (user["id"], post_id)).fetchone()
                if exists:
                    db.execute("DELETE FROM reactions WHERE user_id=? AND post_id=?", (user["id"], post_id))
                    liked = False
                else:
                    db.execute("INSERT INTO reactions(user_id,post_id,created_at) VALUES(?,?,?)", (user["id"], post_id, int(time.time())))
                    liked = True
                count = db.execute("SELECT COUNT(*) FROM reactions WHERE post_id=?", (post_id,)).fetchone()[0]
            self.json_response(200, {"liked": liked, "likes": count})
            return
        if path == "/api/friends/requests":
            user = self.require_user()
            if not user:
                return
            try:
                recipient_id = int(data.get("user_id"))
            except (TypeError, ValueError):
                self.fail(400, "Μη έγκυρος χρήστης.")
                return
            if recipient_id == user["id"]:
                self.fail(400, "Δεν μπορείς να στείλεις αίτημα στον εαυτό σου.")
                return
            try:
                with connect() as db:
                    if db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],recipient_id,recipient_id,user["id"])).fetchone():
                        self.fail(403, "Δεν μπορεί να σταλεί αίτημα σε αυτό το μέλος.")
                        return
                    cursor = db.execute("INSERT INTO friend_requests(sender_id,recipient_id,created_at) VALUES(?,?,?) ON CONFLICT(sender_id,recipient_id) DO UPDATE SET status='pending', created_at=excluded.created_at WHERE friend_requests.status='declined'", (user["id"], recipient_id, int(time.time())))
                    if cursor.rowcount:
                        request = db.execute("SELECT id FROM friend_requests WHERE sender_id=? AND recipient_id=?", (user["id"],recipient_id)).fetchone()
                        db.execute("INSERT INTO notifications(user_id,actor_id,kind,target_id,created_at) VALUES(?,?,'friend_request',?,?)", (recipient_id,user["id"],request["id"],int(time.time())))
            except sqlite3.IntegrityError:
                self.fail(409, "Το αίτημα δεν μπορεί να σταλεί ή υπάρχει ήδη.")
                return
            self.json_response(201, {"ok": True})
            return
        match = re.fullmatch(r"/api/friends/requests/(\d+)/(accept|decline)", path)
        if match:
            user = self.require_user()
            if not user:
                return
            request_id, action = int(match.group(1)), match.group(2)
            status = "accepted" if action == "accept" else "declined"
            with connect() as db:
                request = db.execute("SELECT sender_id FROM friend_requests WHERE id=? AND recipient_id=? AND status='pending'", (request_id,user["id"])).fetchone()
                cursor = db.execute("UPDATE friend_requests SET status=? WHERE id=? AND recipient_id=? AND status='pending'", (status, request_id, user["id"]))
            if cursor.rowcount == 0:
                self.fail(404, "Το αίτημα δεν βρέθηκε ή έχει ήδη διεκπεραιωθεί.")
                return
            if status == "accepted" and request:
                with connect() as db:
                    db.execute("INSERT INTO notifications(user_id,actor_id,kind,target_id,created_at) VALUES(?,?,'friend_accepted',?,?)", (request["sender_id"],user["id"],request_id,int(time.time())))
            self.json_response(200, {"ok": True, "status": status})
            return
        self.fail(404, "Δεν βρέθηκε η υπηρεσία.")

    def email_code_auth(self, path: str, data: dict) -> None:
        email = data.get("email")
        if not isinstance(email, str) or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email.strip()):
            self.fail(400, "Συμπλήρωσε μια έγκυρη διεύθυνση email.")
            return
        email = email.strip().lower()
        try:
            client_ip = str(ipaddress.ip_address(self.headers.get("X-Coinbook-Client-IP", "")))
        except ValueError:
            client_ip = None
        requesting = path == "/api/auth/code"
        if not requesting and (not isinstance(data.get("code"), str) or not re.fullmatch(r"[0-9]{6}", data["code"])):
            self.fail(400, "Συμπλήρωσε τον εξαψήφιο κωδικό.")
            return
        try:
            if requesting:
                supabase.auth("otp", {"email": email, "create_user": True}, client_ip)
                self.json_response(200, {"ok": True})
                return
            result = supabase.auth("verify", {"email": email, "token": data["code"], "type": "email"}, client_ip)
            identity = result.get("user") or {}
            subject = UUID(identity.get("id", ""))
        except supabase.SupabaseError as exc:
            if exc.status == 429:
                self.fail(429, "Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.")
            elif not requesting and exc.status in {400, 401, 403, 422}:
                self.fail(401, "Ο κωδικός είναι λανθασμένος ή έχει λήξει.")
            else:
                self.fail(503, "Η σύνδεση με email δεν είναι διαθέσιμη αυτή τη στιγμή.")
            return
        except (ValueError, TypeError, AttributeError):
            self.fail(503, "Η σύνδεση με email δεν είναι διαθέσιμη αυτή τη στιγμή.")
            return
        if (
            not result.get("access_token") or not identity.get("email_confirmed_at")
            or str(identity.get("email", "")).lower() != email
        ):
            self.fail(401, "Δεν επιβεβαιώθηκε το email.")
            return

        with connect() as db:
            db.execute("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))", (email,))
            account = db.execute("SELECT id,auth_subject FROM users WHERE lower(email)=?", (email,)).fetchone()
            linked = db.execute("SELECT id FROM users WHERE auth_subject=?", (str(subject),)).fetchone()
            if (account and account["auth_subject"] not in {None, str(subject)}) or (
                linked and (not account or linked["id"] != account["id"])
            ):
                self.fail(403, "Δεν είναι δυνατή η σύνδεση με αυτό το email.")
                return
            now = int(time.time())
            if account:
                user_id = account["id"]
                db.execute("UPDATE users SET auth_subject=?,email_verified=1,last_seen=? WHERE id=?", (str(subject), now, user_id))
            else:
                cursor = db.execute(
                    "INSERT INTO users(email,display_name,password_hash,password_salt,created_at,last_seen,email_verified,auth_subject) VALUES(?,?,?,?,?,?,1,?)",
                    (email, "Μέλος Coinbook", b"", b"", now, now, str(subject)),
                )
                user_id = cursor.lastrowid
                db.execute("INSERT INTO profiles(user_id,created_at) VALUES(?,?)", (user_id, now))
                db.execute("INSERT INTO privacy_settings(user_id,updated_at) VALUES(?,?)", (user_id, now))
        self.json_response(200, {"user": self.user_public(user_id)}, {"Set-Cookie": self.issue_session(user_id)})

    def auth(self, path: str, data: dict) -> None:
        email = data.get("email")
        password = data.get("password")
        if not isinstance(email, str) or not isinstance(password, str) or len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email.strip()):
            self.fail(400, "Συμπλήρωσε μια έγκυρη διεύθυνση email και κωδικό.")
            return
        email = email.strip().lower()
        if path == "/api/register":
            name = data.get("display_name")
            if not isinstance(name, str) or not (2 <= len(name.strip()) <= 60):
                self.fail(400, "Το όνομα πρέπει να έχει 2 έως 60 χαρακτήρες.")
                return
            if len(password) < 12 or len(password) > 128:
                self.fail(400, "Ο κωδικός πρέπει να έχει τουλάχιστον 12 χαρακτήρες.")
                return
            salt = secrets.token_bytes(16)
            now = int(time.time())
            try:
                with connect() as db:
                    cursor = db.execute("INSERT INTO users(email,display_name,password_hash,password_salt,created_at,last_seen,email_verified) VALUES(?,?,?,?,?,?,0)", (email, name.strip(), password_digest(password, salt), salt, now, now))
                    user_id = cursor.lastrowid
            except sqlite3.IntegrityError:
                self.fail(409, "Υπάρχει ήδη λογαριασμός με αυτό το email.")
                return
        else:
            with connect() as db:
                user_row = db.execute("SELECT id,password_hash,password_salt,email_verified FROM users WHERE email=?", (email,)).fetchone()
            # Keep a similar password-hash cost for unknown addresses.
            salt = user_row["password_salt"] if user_row else bytes(16)
            candidate = password_digest(password[:128], salt)
            if not user_row or not hmac.compare_digest(candidate, user_row["password_hash"]):
                self.fail(401, "Το email ή ο κωδικός δεν είναι σωστός.")
                return
            if not user_row["email_verified"]:
                self.fail(403, "Πρώτα επιβεβαίωσε το email σου. Χρησιμοποίησε την επιλογή «Επαναποστολή επιβεβαίωσης».")
                return
            user_id = user_row["id"]
        with connect() as db:
            db.execute("INSERT OR IGNORE INTO profiles(user_id,created_at) SELECT id,created_at FROM users WHERE id=?", (user_id,))
            db.execute("INSERT OR IGNORE INTO privacy_settings(user_id,updated_at) SELECT id,created_at FROM users WHERE id=?", (user_id,))
        if path == "/api/register":
            token = create_account_token(user_id, "verify_email")
            try:
                delivery = send_account_link(email, "verify_email", token)
            except (OSError, smtplib.SMTPException, RuntimeError) as exc:
                with connect() as db:
                    db.execute("DELETE FROM account_tokens WHERE user_id=? AND purpose='verify_email'", (user_id,))
                print(f"[Coinbook] Δεν ήταν δυνατή η αποστολή email ({type(exc).__name__}).")
                self.json_response(201, {"verification_required": True, "delivery_failed": True, "message": "Ο λογαριασμός δημιουργήθηκε, αλλά δεν στάλθηκε το email. Έλεγξε τη ρύθμιση email και ζήτησε επαναποστολή."})
                return
            message = "Ο λογαριασμός δημιουργήθηκε. Επιβεβαίωσε το email πριν συνδεθείς."
            if delivery == "local":
                message += " Ο σύνδεσμος εμφανίστηκε στο παράθυρο PowerShell του server."
            self.json_response(201, {"verification_required": True, "message": message})
            return
        self.json_response(200, {"user": self.user_public(user_id)}, {"Set-Cookie": self.issue_session(user_id)})

    @staticmethod
    def user_public(user_id: int) -> dict:
        with connect() as db:
            row = db.execute("SELECT id,email,display_name FROM users WHERE id=?", (user_id,)).fetchone()
        result = dict(row)
        result["is_moderator"] = bool(MODERATOR_EMAIL and result["email"].lower() == MODERATOR_EMAIL)
        return result

    @staticmethod
    def decode_and_store_image(image_data: object) -> str:
        if not isinstance(image_data, str) or len(image_data) > (MAX_IMAGE_BYTES * 4 // 3) + 128:
            raise ValueError("Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.")
        image_match = re.fullmatch(r"data:image/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]*={0,2})", image_data)
        if not image_match:
            raise ValueError("Επίλεξε φωτογραφία JPG, PNG ή WebP.")
        image_bytes = base64.b64decode(image_match.group(1), validate=True)
        if len(image_bytes) > MAX_IMAGE_BYTES:
            raise ValueError("Η φωτογραφία πρέπει να είναι μικρότερη από 4 MB.")
        return Handler.store_image(image_bytes)

    @staticmethod
    def store_image(raw: bytes) -> str:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", Image.DecompressionBombWarning)
                with Image.open(io.BytesIO(raw)) as source:
                    if source.format not in {"JPEG", "PNG", "WEBP"}:
                        raise ValueError("Επίλεξε φωτογραφία JPG, PNG ή WebP.")
                    width, height = source.size
                    if width < 1 or height < 1 or width * height > 24_000_000:
                        raise ValueError("Η φωτογραφία έχει υπερβολικά μεγάλες διαστάσεις.")
                    source.verify()
                with Image.open(io.BytesIO(raw)) as source:
                    image = ImageOps.exif_transpose(source).convert("RGB")
                    image.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
                    filename = f"{secrets.token_urlsafe(24)}.jpg"
                    if CLOUD_MODE:
                        output = io.BytesIO()
                        image.save(output, format="JPEG", quality=88, optimize=True)
                        try:
                            supabase.write_media(filename, output.getvalue())
                        except supabase.SupabaseError as exc:
                            raise ValueError("Δεν ήταν δυνατή η αποθήκευση της φωτογραφίας. Δοκίμασε ξανά.") from exc
                    else:
                        MEDIA_DIR.mkdir(exist_ok=True)
                        image.save(MEDIA_DIR / filename, format="JPEG", quality=88, optimize=True)
                    image.close()
                    return filename
        except ValueError:
            raise
        except (UnidentifiedImageError, Image.DecompressionBombError, Image.DecompressionBombWarning, OSError) as exc:
            raise ValueError("Η φωτογραφία δεν είναι έγκυρη ή έχει υπερβολικά μεγάλες διαστάσεις.") from exc

    @staticmethod
    def delete_media_if_unreferenced(image_url: object) -> None:
        if not isinstance(image_url, str) or not re.fullmatch(r"/media/[A-Za-z0-9_-]{32}\.jpg", image_url):
            return
        with connect() as db:
            referenced = db.execute("SELECT 1 FROM coin_items WHERE image_path=? OR front_image_path=? OR back_image_path=? UNION ALL SELECT 1 FROM posts WHERE image_path=? LIMIT 1", (image_url,image_url,image_url,image_url)).fetchone()
        if not referenced:
            delete_media_file(image_url.removeprefix("/media/"))

    def static_file(self, path: str) -> None:
        if path.startswith("/media/"):
            filename = path.removeprefix("/media/")
            if not re.fullmatch(r"[A-Za-z0-9_-]{32}\.jpg", filename):
                self.send_error(404)
                return
            user = self.get_user()
            if not user:
                self.send_error(404)
                return
            with connect() as db:
                image_url = f"/media/{filename}"
                owners = db.execute("SELECT user_id,visibility FROM coin_items WHERE image_path=? OR front_image_path=? OR back_image_path=?", (image_url,image_url,image_url)).fetchall()
                post_owners = db.execute("SELECT user_id FROM posts WHERE image_path=?", (image_url,)).fetchall()
                coin_visible = any(self.can_view_coin(db, user["id"], coin["user_id"], coin["visibility"]) for coin in owners)
                post_visible = any(
                    not db.execute("SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?)", (user["id"],owner["user_id"],owner["user_id"],user["id"])).fetchone()
                    and self.can_view_profile(db, user["id"], owner["user_id"])
                    and self.can_view_posts(db, user["id"], owner["user_id"])
                    for owner in post_owners
                )
                owned = coin_visible or post_visible
            if not owned:
                self.send_error(404)
                return
            if CLOUD_MODE:
                try:
                    raw = supabase.read_media(filename)
                except supabase.SupabaseError as exc:
                    self.send_error(404 if exc.status == 404 else 503)
                    return
            else:
                try:
                    raw = (MEDIA_DIR / filename).read_bytes()
                except FileNotFoundError:
                    self.send_error(404)
                    return
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "private, no-store")
            self.end_headers()
            self.wfile.write(raw)
            return
        if path == "/":
            path = "/index.html"
        target = (ROOT / path.lstrip("/")).resolve()
        content_types = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
        }
        content_type = content_types.get(target.suffix)
        if target.parent == ROOT and path == f"/{target.name}" and re.fullmatch(
            r"demo-(syracuse|lysimachus|antiochus)-(front|back)\.webp", target.name
        ):
            content_type = "image/webp"
        if ROOT not in target.parents or not target.is_file() or not content_type:
            self.send_error(404)
            return
        raw = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store" if path == "/account-action.html" else "no-cache")
        self.end_headers()
        self.wfile.write(raw)


if __name__ == "__main__":
    if CLOUD_MODE:
        validate_cloud_configuration()
        if len(EDGE_SECRET) < 32:
            raise RuntimeError("Cloud mode requires a strong shared origin secret.")
    else:
        init_db()
    print(f"Coinbook running at http://{HOST}:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
