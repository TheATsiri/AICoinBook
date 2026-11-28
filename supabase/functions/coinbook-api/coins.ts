import {
  bucket,
  canView,
  fail,
  friends,
  id,
  json,
  ok,
  option,
  privateHeaders,
  str,
} from "./shared.ts";
import type { Data, Db, User } from "./shared.ts";
import type { Context } from "./handler.ts";

const photoPath = /^\/media\/([A-Za-z0-9_-]{32}\.jpg)$/;
const maxPhoto = 4 * 1024 * 1024;
const uncategorized = "Χωρίς κατηγορία";
const visibilityOptions = ["private", "friends", "public"] as const;
const conditions = [
  "Ακυκλοφόρητο",
  "Εξαιρετικό",
  "Πολύ καλό",
  "Καλό",
  "Μέτριο",
] as const;

function jpegDimensions(bytes: Uint8Array) {
  if (
    bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9
  ) return;
  for (let offset = 2; offset + 8 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    const length = (bytes[offset] << 8) + bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length || marker === 0xda) return;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (length < 8) return;
      return {
        height: (bytes[offset + 3] << 8) + bytes[offset + 4],
        width: (bytes[offset + 5] << 8) + bytes[offset + 6],
      };
    }
    offset += length;
  }
}

export async function uploadPhoto(value: unknown, touched: Set<string>) {
  if (
    typeof value !== "string" || value.length > Math.ceil(maxPhoto / 3) * 4 + 32
  ) fail(400, "Η φωτογραφία πρέπει να είναι έως 4 MB.");
  const encoded = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
    ?.[1];
  if (!encoded) fail(400, "Η φωτογραφία πρέπει να είναι σε μορφή JPG.");
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  } catch {
    fail(400, "Η φωτογραφία δεν είναι έγκυρη.");
  }
  const dimensions = jpegDimensions(bytes);
  if (
    bytes.length > maxPhoto || !dimensions || !dimensions.width ||
    !dimensions.height ||
    dimensions.width > 2400 || dimensions.height > 2400
  ) fail(400, "Η φωτογραφία δεν είναι έγκυρη.");
  const name =
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))))
      .replaceAll("+", "-").replaceAll("/", "_") + ".jpg";
  const path = `/media/${name}`;
  touched.add(path);
  const { error } = await bucket.upload(name, bytes, {
    contentType: "image/jpeg",
    cacheControl: "0",
    upsert: false,
  });
  if (error) fail(503, "Δεν ήταν δυνατή η αποθήκευση της φωτογραφίας.");
  return path;
}

export async function cleanupMedia(sql: Db, paths: Set<string>) {
  const names = [];
  for (const path of paths) {
    const name = photoPath.exec(path)?.[1];
    if (!name) continue;
    const referenced =
      await sql`SELECT 1 FROM coin_items WHERE ${path} IN (image_path,front_image_path,back_image_path)
      UNION ALL SELECT 1 FROM posts WHERE image_path=${path} LIMIT 1`;
    if (!referenced.length) names.push(name);
  }
  if (names.length && (await bucket.remove(names)).error) {
    throw new Error("Storage cleanup failed");
  }
}

export async function media(sql: Db, user: User, path: string) {
  const name = photoPath.exec(path)?.[1];
  if (!name) fail(404);
  const matchingCoins = await sql`SELECT user_id,visibility FROM coin_items
    WHERE ${path} IN (image_path,front_image_path,back_image_path)`;
  const matchingPosts =
    await sql`SELECT user_id FROM posts WHERE image_path=${path}`;
  let visible = false;
  for (const coin of matchingCoins) {
    if (
      coin.user_id === user.id || (await canView(sql, user.id, coin.user_id) &&
        (coin.visibility === "public" ||
          (coin.visibility === "friends" &&
            await friends(sql, user.id, coin.user_id))))
    ) {
      visible = true;
      break;
    }
  }
  for (const post of matchingPosts) {
    if (!visible && await canView(sql, user.id, post.user_id, true)) {
      visible = true;
    }
  }
  if (!visible) fail(404);
  const { data, error } = await bucket.download(name);
  if (error || !data) fail(404);
  return new Response(data, {
    headers: { ...privateHeaders, "Content-Type": "image/jpeg" },
  });
}

function fields(data: Data, creating: boolean) {
  const rawYear = data.year ?? "";
  const numeric = typeof rawYear === "number" ||
    (typeof rawYear === "string" && /^-?\d+$/.test(rawYear));
  const year = rawYear === "" ? null : numeric ? Number(rawYear) : NaN;
  if (
    year !== null && (!Number.isInteger(year) || year < -5000 || year > 2200)
  ) fail(400, "Μη έγκυρο έτος.");
  return {
    name: str(data.name, 1, 80),
    country: str(data.country, 1, 60),
    denomination: str(data.denomination, 1, 40),
    condition: option(data.condition, conditions),
    collection_name: str(
      data.collection_name ?? (creating ? uncategorized : null),
      1,
      60,
    ),
    description: str(data.description ?? "", 0, 600),
    year,
  };
}

export async function coins(
  { sql, user, method, path, data, query, at, touched }: Context,
) {
  const viewer = user.id;
  if (method === "GET" && path === "/api/coins") {
    const rows =
      await sql`SELECT id,name,country,year,denomination,condition,collection_name,description,visibility,
      image_path,front_image_path,back_image_path,created_at FROM coin_items WHERE user_id=${viewer} ORDER BY created_at DESC`;
    return json({ coins: rows });
  }
  if (method === "GET" && path === "/api/collections") {
    return json({
      collections:
        await sql`SELECT collection_name,count(*) coin_count FROM coin_items
      WHERE user_id=${viewer} GROUP BY collection_name ORDER BY collection_name`,
    });
  }
  if (method === "GET" && path === "/api/explore") {
    const search = (query.get("q") ?? "").trim().slice(0, 60);
    const pattern = `%${search}%`;
    const rows =
      await sql`SELECT u.id user_id,u.display_name,p.bio,p.location,c.collection_name,count(c.id) coin_count,
      (SELECT i.name FROM coin_items i WHERE i.user_id=u.id AND i.collection_name=c.collection_name
        AND i.visibility='public' ORDER BY i.created_at DESC LIMIT 1) featured_coin,
      (SELECT coalesce(i.front_image_path,i.image_path,i.back_image_path) FROM coin_items i
        WHERE i.user_id=u.id AND i.collection_name=c.collection_name AND i.visibility='public'
        ORDER BY i.created_at DESC LIMIT 1) cover_image
      FROM coin_items c JOIN users u ON u.id=c.user_id LEFT JOIN profiles p ON p.user_id=u.id
      WHERE c.visibility='public' AND ((${search}='' AND c.user_id=${viewer}) OR
        (${search}<>'' AND (u.display_name ILIKE ${pattern} OR c.collection_name ILIKE ${pattern} OR c.name ILIKE ${pattern})))
      GROUP BY u.id,u.display_name,p.bio,p.location,c.collection_name ORDER BY count(c.id) DESC,u.display_name LIMIT 60`;
    const visible = [];
    const allowed = new Map<number, boolean>();
    for (const row of rows) {
      if (!allowed.has(row.user_id)) {
        allowed.set(row.user_id, await canView(sql, viewer, row.user_id));
      }
      if (allowed.get(row.user_id)) visible.push(row);
    }
    return json({ collections: visible });
  }
  const member = /^\/api\/users\/(\d+)\/(collections|coins)$/.exec(path);
  if (method === "GET" && member) {
    const owner = id(member[1]);
    if (!await canView(sql, viewer, owner)) fail(404);
    const [profile] =
      await sql`SELECT id,display_name FROM users WHERE id=${owner}`;
    if (!profile) fail(404);
    const isFriend = await friends(sql, viewer, owner);
    if (member[2] === "collections") {
      return json({
        user: profile,
        collections:
          await sql`SELECT collection_name,count(*) coin_count FROM coin_items
        WHERE user_id=${owner} AND (${owner}=${viewer} OR visibility='public' OR (${isFriend} AND visibility='friends'))
        GROUP BY collection_name ORDER BY collection_name`,
      });
    }
    const name = query.get("collection") ?? "";
    const rows =
      await sql`SELECT id,name,country,year,denomination,condition,collection_name,description,visibility,image_path,
      front_image_path,back_image_path,created_at FROM coin_items WHERE user_id=${owner} AND collection_name=${name}
      AND (${owner}=${viewer} OR visibility='public' OR (${isFriend} AND visibility='friends')) ORDER BY created_at DESC`;
    if (!rows.length) fail(404);
    return json({ user: profile, coins: rows });
  }
  if (method === "POST" && path === "/api/coins") {
    const field = fields(data, true);
    const front = data.front_image_data ?? data.image_data;
    const frontPath = front ? await uploadPhoto(front, touched) : null;
    const backPath = data.back_image_data
      ? await uploadPhoto(data.back_image_data, touched)
      : null;
    const [coin] = await sql`INSERT INTO coin_items ${
      sql({
        ...field,
        user_id: viewer,
        image_path: frontPath,
        front_image_path: frontPath,
        back_image_path: backPath,
        created_at: at,
      })
    } RETURNING id,name,country,year,denomination,condition,collection_name,description,visibility,image_path,
      front_image_path,back_image_path,created_at`;
    await sql`INSERT INTO collection_visibility(user_id,collection_name,visibility,updated_at)
      VALUES(${viewer},${field.collection_name},'private',${at}) ON CONFLICT DO NOTHING`;
    return json({ coin }, 201);
  }
  if (
    method === "POST" &&
    (path === "/api/collections/delete" ||
      path === "/api/collections/visibility")
  ) {
    const name = str(data.collection_name, 1, 60);
    if (path.endsWith("/delete")) {
      if (name === uncategorized) {
        fail(400, "Η προεπιλεγμένη συλλογή δεν διαγράφεται.");
      }
      const rows =
        await sql`UPDATE coin_items SET collection_name=${uncategorized}
        WHERE user_id=${viewer} AND collection_name=${name} RETURNING id`;
      if (!rows.length) fail(404);
      await sql`DELETE FROM collection_visibility WHERE user_id=${viewer} AND collection_name=${name}`;
      return json({ ...ok, moved_coin_count: rows.length });
    }
    const visibility = option(data.visibility, visibilityOptions);
    if (
      !(await sql`SELECT 1 FROM coin_items WHERE user_id=${viewer} AND collection_name=${name} LIMIT 1`)
        .length
    ) fail(404);
    await sql`INSERT INTO collection_visibility(user_id,collection_name,visibility,updated_at) VALUES(${viewer},${name},${visibility},${at})
      ON CONFLICT(user_id,collection_name) DO UPDATE SET visibility=EXCLUDED.visibility,updated_at=EXCLUDED.updated_at`;
    return json({ collection_name: name, visibility });
  }
  const coinRoute =
    /^\/api\/coins\/(\d+)(?:\/(visibility|photo\/(front|back)))?$/.exec(path);
  if (!coinRoute || (method !== "POST" && method !== "DELETE")) return;
  const coinId = id(coinRoute[1]);
  const action = coinRoute[2];
  if (method === "DELETE" && action) return;
  const [old] =
    await sql`SELECT image_path,front_image_path,back_image_path FROM coin_items
    WHERE id=${coinId} AND user_id=${viewer} FOR UPDATE`;
  if (!old) fail(404);
  if (method === "DELETE") {
    await sql`DELETE FROM coin_items WHERE id=${coinId} AND user_id=${viewer}`;
    for (
      const path of [old.image_path, old.front_image_path, old.back_image_path]
    ) if (path) touched.add(path);
    return json(ok);
  }
  if (action === "visibility") {
    const visibility = option(data.visibility, visibilityOptions);
    await sql`UPDATE coin_items SET visibility=${visibility} WHERE id=${coinId} AND user_id=${viewer}`;
    return json({ coin_id: coinId, visibility });
  }
  if (coinRoute[3]) {
    const imagePath = await uploadPhoto(data.image_data, touched);
    if (coinRoute[3] === "front") {
      await sql`UPDATE coin_items SET image_path=${imagePath},front_image_path=${imagePath} WHERE id=${coinId} AND user_id=${viewer}`;
      if (old.image_path) touched.add(old.image_path);
      if (old.front_image_path) touched.add(old.front_image_path);
    } else {
      await sql`UPDATE coin_items SET back_image_path=${imagePath} WHERE id=${coinId} AND user_id=${viewer}`;
      if (old.back_image_path) touched.add(old.back_image_path);
    }
    return json({ image_path: imagePath, side: coinRoute[3] });
  }
  const field = fields(data, false);
  const front = data.front_image_data
    ? await uploadPhoto(data.front_image_data, touched)
    : old.front_image_path ?? old.image_path;
  const back = data.back_image_data
    ? await uploadPhoto(data.back_image_data, touched)
    : old.back_image_path;
  await sql`UPDATE coin_items SET ${
    sql({
      ...field,
      image_path: front,
      front_image_path: front,
      back_image_path: back,
    })
  }
    WHERE id=${coinId} AND user_id=${viewer}`;
  for (
    const path of [old.image_path, old.front_image_path, old.back_image_path]
  ) if (path) touched.add(path);
  return json({ ...ok, coin_id: coinId });
}
