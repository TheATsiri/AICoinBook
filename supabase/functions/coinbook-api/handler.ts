import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { ApiError, db, fail, json, moderator, now, ok, str } from "./shared.ts";
import type { Data, Db, User } from "./shared.ts";
import { content } from "./content.ts";
import { cleanupMedia, coins, media } from "./coins.ts";
import { social } from "./social.ts";

const encoder = new TextEncoder();
const edgeSecret = encoder.encode(Deno.env.get("COINBOOK_EDGE_SECRET") ?? "");
const maxBody = 12 * 1024 * 1024;
const cookieName = "coinbook_session";
const ttl = 86400;
const cookie = (value: string, age = ttl) =>
  `${cookieName}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Strict; Secure`;
const randomToken = () =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(32)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
const digest = async (token: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(token)));

async function readData(request: Request, limit: number): Promise<Data> {
  if (
    !request.headers.get("Content-Type")?.toLowerCase().startsWith(
      "application/json",
    ) || !request.body
  ) {
    fail(400, "Απαιτείται JSON αίτημα.");
  }
  let size = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let raw = "";
  try {
    for await (const chunk of request.body) {
      size += chunk.byteLength;
      if (size > limit) fail(413, "Το αίτημα είναι πολύ μεγάλο.");
      raw += decoder.decode(chunk, { stream: true });
    }
    const result = JSON.parse(raw + decoder.decode());
    if (result && typeof result === "object" && !Array.isArray(result)) {
      return result;
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
  }
  fail(400, "Μη έγκυρα δεδομένα JSON.");
}

const usernamePattern = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const legacyEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const badCredentials = "Λανθασμένο όνομα χρήστη ή κωδικός.";
const busy = "Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.";

async function passwordHash(password: string, salt: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 },
      key,
      256,
    ),
  );
}

async function allowAttempt(
  sql: Db,
  scope: string,
  window: number,
  limit: number,
) {
  const key = await digest(
    `${Deno.env.get("COINBOOK_EDGE_SECRET")!}:password:${scope}`,
  );
  const [attempt] =
    await sql`INSERT INTO password_attempts(key,window_start,attempts)
    VALUES (${key},${window},1)
    ON CONFLICT (key,window_start) DO UPDATE SET attempts=password_attempts.attempts+1
    WHERE password_attempts.attempts<${limit} RETURNING attempts`;
  return !!attempt;
}

async function passwordLogin(
  register: boolean,
  data: Data,
  forwardedIp: string | null,
) {
  const identifier = str(data.username, 3, 254).toLowerCase();
  const byEmail = !register && legacyEmailPattern.test(identifier);
  if (
    !byEmail &&
    (!usernamePattern.test(identifier) ||
      (register && /^member-\d+$/.test(identifier)))
  ) {
    fail(
      400,
      register
        ? "Το όνομα χρήστη χρειάζεται 3–32 λατινικούς χαρακτήρες, αριθμούς, τελείες, παύλες ή κάτω παύλες."
        : badCredentials,
    );
  }
  const password = data.password;
  if (
    typeof password !== "string" || password.length > 128 ||
    password.length < (register ? 15 : 1)
  ) {
    fail(
      400,
      register
        ? "Ο κωδικός χρειάζεται τουλάχιστον 15 χαρακτήρες."
        : badCredentials,
    );
  }
  const displayName = register ? str(data.display_name, 2, 60) : "";
  const ip = forwardedIp && isIP(forwardedIp) ? forwardedIp : "unknown";
  const at = now();
  const window = at - (at % 900);
  const lookup = await db.begin(async (sql) => {
    await setSchema(sql);
    await sql`DELETE FROM password_attempts WHERE window_start<${window - 900}`;
    if (
      !await allowAttempt(
        sql,
        `${register ? "register" : "login"}:ip:${ip}`,
        window,
        register ? 5 : 30,
      )
    ) {
      return { allowed: false };
    }
    if (register) return { allowed: true };
    const [account] =
      await sql`SELECT id,email,username,display_name,password_hash,password_salt,email_verified FROM users
      WHERE ${
        byEmail ? sql`lower(email)=${identifier}` : sql`username=${identifier}`
      }`;
    const allowed = await allowAttempt(
      sql,
      `login:account:${account?.id ?? identifier}`,
      window,
      10,
    );
    return { allowed, account };
  });
  if (!lookup.allowed) fail(429, busy);

  const salt = register
    ? crypto.getRandomValues(new Uint8Array(16))
    : new Uint8Array(
      lookup.account?.password_salt?.length === 16
        ? lookup.account.password_salt
        : new Uint8Array(16),
    );
  const hash = await passwordHash(password, salt);
  if (!register) {
    const stored = lookup.account?.password_hash;
    if (stored?.length !== 32 || !timingSafeEqual(stored, hash)) {
      fail(401, badCredentials);
    }
  }

  const token = randomToken();
  const tokenHash = await digest(token);
  const user = await db.begin(async (sql) => {
    await setSchema(sql);
    let account = lookup.account;
    if (register) {
      [account] =
        await sql`INSERT INTO users(username,display_name,password_hash,password_salt,created_at,last_seen,email_verified)
        VALUES (${identifier},${displayName},${hash},${salt},${at},${at},0)
        ON CONFLICT (username) DO NOTHING RETURNING id,email,username,display_name`;
      if (!account) fail(409, "Αυτό το όνομα χρήστη χρησιμοποιείται ήδη.");
      await sql`INSERT INTO profiles(user_id,created_at) VALUES(${account.id},${at})`;
      await sql`INSERT INTO privacy_settings(user_id,updated_at) VALUES(${account.id},${at})`;
    } else {
      await sql`UPDATE users SET last_seen=${at} WHERE id=${account!.id}`;
    }
    await sql`INSERT INTO sessions(token_hash,user_id,expires_at,created_at)
      VALUES(${tokenHash},${account!.id},${at + ttl},${at})`;
    await sql`DELETE FROM sessions WHERE expires_at<=${at}`;
    return {
      id: account!.id,
      email: account!.email,
      username: account!.username,
      display_name: account!.display_name,
      is_moderator: account!.email_verified === 1 && moderator(account!.email),
    };
  });
  return json({ user }, register ? 201 : 200, cookie(token));
}

function setSchema(sql: Db) {
  return sql`SET LOCAL search_path TO coinbook_private, pg_catalog`;
}

export async function handle(request: Request) {
  const received = encoder.encode(request.headers.get("X-Coinbook-Edge") ?? "");
  if (
    edgeSecret.length < 32 || received.length !== edgeSecret.length ||
    !timingSafeEqual(received, edgeSecret)
  ) return json({}, 404);

  const url = new URL(request.url);
  const path = url.pathname.replace(/^.*?\/coinbook-api(?=\/|$)/, "");
  const method = request.method;
  const touched = new Set<string>();
  try {
    if (method !== "GET" && method !== "POST" && method !== "DELETE") fail(405);
    if (path === "/api/auth/config" && method === "GET") {
      return json({ usernamePassword: true });
    }
    if (path === "/api/auth/code" || path === "/api/auth/verify") fail(404);
    const passwordRoute = path === "/api/login" || path === "/api/register";
    const data = method === "POST"
      ? await readData(request, passwordRoute ? 4096 : maxBody)
      : {};
    if (method === "POST" && passwordRoute) {
      return await passwordLogin(
        path === "/api/register",
        data,
        request.headers.get("X-Coinbook-Client-IP"),
      );
    }
    const token = request.headers.get("Cookie")?.match(
      /(?:^|;\s*)coinbook_session=([a-f0-9]{64})(?:;|$)/,
    )?.[1];
    const hash = token ? await digest(token) : null;
    return await db.begin(async (sql) => {
      await setSchema(sql);
      if (method === "GET" && path === "/health") {
        const [ready] =
          await sql`SELECT 1 FROM schema_migrations WHERE version=6`;
        return json({ ok: !!ready }, ready ? 200 : 503);
      }
      if (method === "DELETE" && path === "/api/session") {
        if (hash) {
          const [session] =
            await sql`DELETE FROM sessions WHERE token_hash=${hash} RETURNING user_id`;
          if (session) {
            await sql`UPDATE users SET last_seen=0 WHERE id=${session.user_id}`;
          }
        }
        return json(ok, 200, cookie("", 0));
      }
      if (!hash) {
        fail(
          path.startsWith("/media/") ? 404 : 401,
          "Χρειάζεται να συνδεθείς για να συνεχίσεις.",
        );
      }
      const at = now();
      const [account] =
        await sql`SELECT u.id,u.email,u.username,u.display_name,u.email_verified FROM sessions s
        JOIN users u ON u.id=s.user_id WHERE s.token_hash=${hash} AND s.expires_at>${at}`;
      if (!account) {
        fail(
          path.startsWith("/media/") ? 404 : 401,
          "Χρειάζεται να συνδεθείς για να συνεχίσεις.",
        );
      }
      const user: User = {
        id: account.id,
        email: account.email,
        username: account.username,
        display_name: account.display_name,
        is_moderator: account.email_verified === 1 && moderator(account.email),
      };
      await sql`UPDATE users SET last_seen=${at} WHERE id=${user.id} AND last_seen<${
        at - 60
      }`;
      if (method === "GET" && path === "/api/me") return json({ user });
      if (method === "GET" && path.startsWith("/media/")) {
        return await media(sql, user, path);
      }
      const context = {
        sql,
        user,
        path,
        method,
        data,
        at,
        query: url.searchParams,
        touched,
      };
      return await content(context) ?? await coins(context) ??
        await social(context) ?? fail(404);
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return json({ error: error.message }, error.status);
    }
    console.error(
      "Coinbook request failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    return json(
      { error: "Η υπηρεσία δεν είναι διαθέσιμη αυτή τη στιγμή." },
      503,
    );
  } finally {
    if (touched.size) {
      try {
        await db.begin(async (sql) => {
          await setSchema(sql);
          await cleanupMedia(sql, touched);
        });
      } catch {
        console.error("Coinbook media cleanup failed");
      }
    }
  }
}

export type Context = {
  sql: Db;
  user: User;
  path: string;
  method: string;
  data: Data;
  at: number;
  query: URLSearchParams;
  touched: Set<string>;
};
