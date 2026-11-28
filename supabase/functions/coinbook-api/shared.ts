import postgres from "npm:postgres@3.4.7";
import { createClient } from "npm:@supabase/supabase-js@2.110.0";

export type Db = postgres.TransactionSql;
export type Data = Record<string, unknown>;
export type User = {
  id: number;
  email: string;
  display_name: string;
  is_moderator: boolean;
};

const databaseCa = Deno.env.get("COINBOOK_DB_CA_BASE64");
export const db = postgres(Deno.env.get("COINBOOK_DATABASE_URL") ?? "", {
  ...(databaseCa &&
    { ssl: { ca: atob(databaseCa), rejectUnauthorized: true } }),
  prepare: false,
  max: 2,
  connect_timeout: 10,
  types: { bigint: { to: 20, from: [20], serialize: String, parse: Number } },
});
export function supabase(clientIp?: string | null) {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("COINBOOK_SUPABASE_SECRET_KEY")!,
    {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { headers: clientIp ? { "Sb-Forwarded-For": clientIp } : {} },
    },
  );
}
export const bucket = supabase().storage.from(
  Deno.env.get("COINBOOK_SUPABASE_MEDIA_BUCKET") ?? "coinbook-media",
);
export const now = () => Math.floor(Date.now() / 1000);
export const ok = { ok: true };
export const privateHeaders = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
export function fail(
  status: number,
  message = "Η υπηρεσία ή το περιεχόμενο δεν βρέθηκε.",
): never {
  throw new ApiError(status, message);
}
export function json(payload: unknown, status = 200, cookie?: string) {
  const headers = new Headers(privateHeaders);
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(payload, { status, headers });
}
export function str(value: unknown, min: number, max: number) {
  if (typeof value !== "string") fail(400, "Μη έγκυρα δεδομένα.");
  const text = value.trim();
  if (text.length < min || text.length > max) {
    fail(400, "Μη έγκυρο μήκος κειμένου.");
  }
  return text;
}
export function option<const T extends string>(
  value: unknown,
  values: readonly T[],
): T {
  if (typeof value !== "string" || !values.some((item) => item === value)) {
    fail(400, "Μη έγκυρη επιλογή.");
  }
  return value as T;
}
export function id(value: unknown) {
  const result = typeof value === "number"
    ? value
    : typeof value === "string" && /^\d+$/.test(value)
    ? Number(value)
    : 0;
  if (!Number.isSafeInteger(result) || result < 1) {
    fail(400, "Μη έγκυρο αναγνωριστικό.");
  }
  return result;
}
export function moderator(email: string) {
  const configured = Deno.env.get("COINBOOK_MODERATOR_EMAIL")?.trim()
    .toLowerCase();
  return !!configured && email.toLowerCase() === configured;
}

export async function blocked(sql: Db, first: number, second: number) {
  return (await sql`SELECT 1 FROM user_blocks WHERE (blocker_id=${first} AND blocked_id=${second})
    OR (blocker_id=${second} AND blocked_id=${first}) LIMIT 1`).length > 0;
}
export async function friends(sql: Db, first: number, second: number) {
  return (await sql`SELECT 1 FROM friend_requests WHERE status='accepted'
    AND ((sender_id=${first} AND recipient_id=${second}) OR (sender_id=${second} AND recipient_id=${first})) LIMIT 1`)
    .length > 0;
}
export async function canView(
  sql: Db,
  viewer: number,
  owner: number,
  posts = false,
) {
  if (viewer === owner) return true;
  if (await blocked(sql, viewer, owner)) return false;
  const [settings] =
    await sql`SELECT profile_visibility, posts_visibility FROM privacy_settings WHERE user_id=${owner}`;
  if (settings?.profile_visibility === "private") return false;
  if (
    settings?.profile_visibility === "friends" ||
    (posts && settings?.posts_visibility === "friends")
  ) {
    return friends(sql, viewer, owner);
  }
  return true;
}
export async function notify(
  sql: Db,
  user: number,
  actor: number,
  kind: string,
  target: number,
  at: number,
) {
  await sql`INSERT INTO notifications(user_id,actor_id,kind,target_id,created_at)
    VALUES (${user},${actor},${kind},${target},${at})`;
}
