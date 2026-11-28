import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import {
  ApiError,
  db,
  fail,
  json,
  moderator,
  now,
  ok,
  str,
  supabase,
} from "./shared.ts";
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

async function readData(request: Request): Promise<Data> {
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
      if (size > maxBody) fail(413, "Το αίτημα είναι πολύ μεγάλο.");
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

async function codeLogin(path: string, data: Data, ip: string | null) {
  const email = str(data.email, 3, 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(400, "Συμπλήρωσε μια έγκυρη διεύθυνση email.");
  }
  const client = supabase(ip && isIP(ip) ? ip : null);
  if (path === "/api/auth/code") {
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true },
    });
    if (error?.status === 429) {
      fail(429, "Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.");
    }
    if (error) fail(503, "Δεν ήταν δυνατή η αποστολή του κωδικού.");
    return json(ok);
  }
  if (typeof data.code !== "string" || !/^[0-9]{6}$/.test(data.code)) {
    fail(400, "Συμπλήρωσε τον εξαψήφιο κωδικό.");
  }
  const { data: verified, error } = await client.auth.verifyOtp({
    email,
    token: data.code,
    type: "email",
  });
  if (error?.status === 429) {
    fail(429, "Πολλές προσπάθειες. Δοκίμασε ξανά σε λίγο.");
  }
  if (error && (!error.status || error.status >= 500)) {
    fail(503, "Η σύνδεση δεν είναι διαθέσιμη αυτή τη στιγμή.");
  }
  const identity = verified?.user;
  if (
    error || !verified?.session || !identity?.email_confirmed_at ||
    identity.email?.toLowerCase() !== email
  ) {
    fail(401, "Ο κωδικός είναι λανθασμένος ή έχει λήξει.");
  }
  const token = randomToken();
  const hash = await digest(token);
  const at = now();
  const user = await db.begin(async (sql) => {
    await setSchema(sql);
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${email},0))`;
    const [existing] =
      await sql`SELECT id, auth_subject, email, display_name FROM users WHERE lower(email)=${email}`;
    const [linked] =
      await sql`SELECT id FROM users WHERE auth_subject=${identity.id}`;
    if (
      (existing?.auth_subject && existing.auth_subject !== identity.id) ||
      (linked && linked.id !== existing?.id)
    ) {
      fail(403, "Δεν είναι δυνατή η σύνδεση με αυτό το email.");
    }
    let account = existing;
    if (account) {
      await sql`UPDATE users SET auth_subject=${identity.id},email_verified=1,last_seen=${at} WHERE id=${account.id}`;
    } else {
      [account] =
        await sql`INSERT INTO users(email,display_name,password_hash,password_salt,created_at,last_seen,email_verified,auth_subject)
        VALUES (${email},'Μέλος Coinbook','','',${at},${at},1,${identity.id}) RETURNING id,email,display_name`;
      await sql`INSERT INTO profiles(user_id,created_at) VALUES(${account.id},${at})`;
      await sql`INSERT INTO privacy_settings(user_id,updated_at) VALUES(${account.id},${at})`;
    }
    await sql`INSERT INTO sessions(token_hash,user_id,expires_at,created_at) VALUES(${hash},${account.id},${
      at + ttl
    },${at})`;
    await sql`DELETE FROM sessions WHERE expires_at<=${at}`;
    return {
      id: account.id,
      email: account.email,
      display_name: account.display_name,
      is_moderator: moderator(account.email),
    };
  });
  return json({ user }, 200, cookie(token));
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
      return json({ emailCode: true });
    }
    const data = method === "POST" ? await readData(request) : {};
    if (
      method === "POST" &&
      (path === "/api/auth/code" || path === "/api/auth/verify")
    ) {
      return await codeLogin(
        path,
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
          await sql`SELECT 1 FROM schema_migrations WHERE version=5`;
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
        await sql`SELECT u.id,u.email,u.display_name FROM sessions s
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
        display_name: account.display_name,
        is_moderator: moderator(account.email),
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
