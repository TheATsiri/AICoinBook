import {
  blocked,
  canView,
  fail,
  id,
  json,
  notify,
  ok,
  option,
  str,
} from "./shared.ts";
import type { Db } from "./shared.ts";
import { uploadPhoto } from "./coins.ts";
import type { Context } from "./handler.ts";

async function likers(sql: Db, viewer: number, comment: number) {
  const rows =
    await sql`SELECT u.id,u.display_name FROM comment_reactions cr JOIN users u ON u.id=cr.user_id
    WHERE cr.comment_id=${comment} ORDER BY cr.created_at,u.display_name`;
  const names = [];
  for (const row of rows) {
    if (await canView(sql, viewer, row.id)) names.push(row.display_name);
  }
  return names;
}

function posts(sql: Db, viewer: number, postId: number | null) {
  return sql`SELECT p.id,p.body,p.image_path,p.created_at,u.id user_id,u.display_name,
    (SELECT count(*) FROM reactions r WHERE r.post_id=p.id) likes,
    (SELECT count(*) FROM comments c WHERE c.post_id=p.id) comment_count,
    EXISTS(SELECT 1 FROM reactions r WHERE r.post_id=p.id AND r.user_id=${viewer}) liked
    FROM posts p JOIN users u ON u.id=p.user_id WHERE
    ${postId === null ? sql`TRUE` : sql`p.id=${postId}`}
    AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
      (b.blocker_id=${viewer} AND b.blocked_id=p.user_id) OR (b.blocker_id=p.user_id AND b.blocked_id=${viewer}))
    ORDER BY p.created_at DESC,p.id DESC LIMIT 200`;
}

async function postOwner(sql: Db, viewer: number, post: number) {
  const [row] = await sql`SELECT user_id FROM posts WHERE id=${post}`;
  if (!row || !await canView(sql, viewer, row.user_id, true)) {
    fail(404, "Η δημοσίευση δεν είναι διαθέσιμη.");
  }
  return row.user_id as number;
}

export async function content(
  { sql, user, path, method, at, data, touched }: Context,
) {
  const viewer = user.id;
  if (path === "/api/posts") {
    if (method === "GET") {
      const rows = await posts(sql, viewer, null);
      const result = [];
      const allowed = new Map<number, boolean>();
      for (const row of rows) {
        if (!allowed.has(row.user_id)) {
          allowed.set(
            row.user_id,
            await canView(sql, viewer, row.user_id, true),
          );
        }
        if (allowed.get(row.user_id)) result.push(row);
        if (result.length === 50) break;
      }
      return json({ posts: result });
    }
    if (method === "POST") {
      const body = str(data.body, 0, 600);
      if (!body && !data.image_data) {
        fail(400, "Η δημοσίευση χρειάζεται κείμενο ή φωτογραφία.");
      }
      const imagePath = data.image_data
        ? await uploadPhoto(data.image_data, touched)
        : null;
      const [created] =
        await sql`INSERT INTO posts(user_id,body,image_path,created_at)
        VALUES(${viewer},${body || " "},${imagePath},${at}) RETURNING id`;
      const [post] = await posts(sql, viewer, created.id);
      return json({ post }, 201);
    }
  }

  const matched = /^\/api\/posts\/(\d+)(?:\/(comments|edit|delete|reaction))?$/
    .exec(path);
  if (matched) {
    const postId = id(matched[1]);
    const action = matched[2];
    if (method === "GET" && !action) {
      await postOwner(sql, viewer, postId);
      const [post] = await posts(sql, viewer, postId);
      if (!post) fail(404);
      return json({ post });
    }
    if (method === "POST" && action === "edit") {
      const body = str(data.body, 0, 600);
      const [post] =
        await sql`SELECT image_path FROM posts WHERE id=${postId} AND user_id=${viewer} FOR UPDATE`;
      if (!post) fail(404);
      if (!body && !post.image_path) {
        fail(400, "Η δημοσίευση χρειάζεται κείμενο ή φωτογραφία.");
      }
      await sql`UPDATE posts SET body=${
        body || " "
      } WHERE id=${postId} AND user_id=${viewer}`;
      return json(ok);
    }
    if (method === "POST" && action === "delete") {
      const [post] =
        await sql`DELETE FROM posts WHERE id=${postId} AND user_id=${viewer} RETURNING image_path`;
      if (!post) fail(404);
      await sql`DELETE FROM notifications WHERE kind='comment' AND target_id=${postId}`;
      if (post.image_path) touched.add(post.image_path);
      return json(ok);
    }
    if (action === "comments" && (method === "GET" || method === "POST")) {
      const owner = await postOwner(sql, viewer, postId);
      if (method === "GET") {
        const rows =
          await sql`SELECT c.id,c.post_id,c.user_id,u.display_name,c.body,c.created_at,
          (SELECT count(*) FROM comment_reactions cr WHERE cr.comment_id=c.id) likes,
          EXISTS(SELECT 1 FROM comment_reactions cr WHERE cr.comment_id=c.id AND cr.user_id=${viewer}) liked
          FROM comments c JOIN users u ON u.id=c.user_id WHERE c.post_id=${postId}
          AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE
            (b.blocker_id=${viewer} AND b.blocked_id=c.user_id) OR (b.blocker_id=c.user_id AND b.blocked_id=${viewer}))
          ORDER BY c.created_at,c.id`;
        const comments = [];
        for (const row of rows) {
          comments.push({
            ...row,
            liked_by: await likers(sql, viewer, row.id),
          });
        }
        return json({ comments });
      }
      const body = str(data.body, 1, 500);
      const [created] =
        await sql`INSERT INTO comments(post_id,user_id,body,created_at)
        VALUES(${postId},${viewer},${body},${at}) RETURNING id,post_id,user_id,body,created_at`;
      if (owner !== viewer) {
        await notify(sql, owner, viewer, "comment", postId, at);
      }
      const [{ count }] =
        await sql`SELECT count(*) FROM comments WHERE post_id=${postId}`;
      return json({
        comment: { ...created, display_name: user.display_name },
        comment_count: count,
      }, 201);
    }
    if (method === "POST" && action === "reaction") {
      await postOwner(sql, viewer, postId);
      await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`post-reaction:${postId}:${viewer}`},0))`;
      const [removed] =
        await sql`DELETE FROM reactions WHERE user_id=${viewer} AND post_id=${postId} RETURNING user_id`;
      if (!removed) {
        await sql`INSERT INTO reactions(user_id,post_id,created_at) VALUES(${viewer},${postId},${at})`;
      }
      const [{ count }] =
        await sql`SELECT count(*) FROM reactions WHERE post_id=${postId}`;
      return json({ liked: !removed, likes: count });
    }
  }

  const comment = /^\/api\/comments\/(\d+)\/(delete|reaction)$/.exec(path);
  if (method === "POST" && comment) {
    const commentId = id(comment[1]);
    if (comment[2] === "delete") {
      const [deleted] =
        await sql`DELETE FROM comments WHERE id=${commentId} AND user_id=${viewer} RETURNING post_id`;
      if (!deleted) fail(404);
      const [{ count }] =
        await sql`SELECT count(*) FROM comments WHERE post_id=${deleted.post_id}`;
      return json({ ...ok, post_id: deleted.post_id, comment_count: count });
    }
    const [target] =
      await sql`SELECT user_id,post_id FROM comments WHERE id=${commentId}`;
    if (!target || await blocked(sql, viewer, target.user_id)) fail(404);
    await postOwner(sql, viewer, target.post_id);
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`comment-reaction:${commentId}:${viewer}`},0))`;
    const [removed] =
      await sql`DELETE FROM comment_reactions WHERE comment_id=${commentId} AND user_id=${viewer} RETURNING user_id`;
    if (!removed) {
      await sql`INSERT INTO comment_reactions(comment_id,user_id,created_at) VALUES(${commentId},${viewer},${at})`;
    }
    const [{ count }] =
      await sql`SELECT count(*) FROM comment_reactions WHERE comment_id=${commentId}`;
    return json({
      liked: !removed,
      likes: count,
      liked_by: await likers(sql, viewer, commentId),
    });
  }

  if (method === "POST" && path === "/api/reports") {
    const target = id(data.target_id);
    const type = option(data.target_type, ["post", "comment", "user"]);
    const reason = option(data.reason, ["scam", "harassment", "spam", "other"]);
    const details = str(data.details ?? "", 0, 500);
    const [row] = type === "user"
      ? await sql`SELECT id user_id FROM users WHERE id=${target}`
      : type === "post"
      ? await sql`SELECT user_id FROM posts WHERE id=${target}`
      : await sql`SELECT user_id FROM comments WHERE id=${target}`;
    if (!row) fail(404);
    if (row.user_id === viewer) {
      fail(400, "Δεν μπορείς να αναφέρεις δικό σου περιεχόμενο.");
    }
    await sql`SELECT pg_advisory_xact_lock(hashtextextended(${`report:${type}:${target}:${viewer}`},0))`;
    if (
      (await sql`SELECT 1 FROM reports WHERE reporter_id=${viewer} AND target_type=${type}
      AND target_id=${target} AND status='open'`).length
    ) fail(409, "Έχεις ήδη αναφέρει αυτό το περιεχόμενο.");
    const [report] =
      await sql`INSERT INTO reports(reporter_id,target_type,target_id,reason,details,created_at)
      VALUES(${viewer},${type},${target},${reason},${details},${at}) RETURNING id`;
    return json({ ...ok, report_id: report.id }, 201);
  }
  if (method === "GET" && path === "/api/moderation/reports") {
    if (!user.is_moderator) fail(403);
    const reports =
      await sql`SELECT r.id,r.target_type,r.target_id,r.reason,r.details,r.status,r.created_at,
      reporter.display_name reporter_name,coalesce(target.display_name,'Μη διαθέσιμο μέλος') target_author,
      CASE WHEN r.target_type='user' OR target.id IS NULL THEN 'Αναφορά προφίλ' ELSE left(coalesce(p.body,c.body),280) END target_preview
      FROM reports r JOIN users reporter ON reporter.id=r.reporter_id
      LEFT JOIN posts p ON r.target_type='post' AND p.id=r.target_id
      LEFT JOIN comments c ON r.target_type='comment' AND c.id=r.target_id
      LEFT JOIN users target ON target.id=coalesce(p.user_id,c.user_id,CASE WHEN r.target_type='user' THEN r.target_id END)
      WHERE r.status='open' ORDER BY r.created_at ASC LIMIT 200`;
    return json({ reports });
  }
  const report = /^\/api\/moderation\/reports\/(\d+)$/.exec(path);
  if (method === "POST" && report) {
    if (!user.is_moderator) fail(403);
    const status = option(data.status, ["resolved", "dismissed"]);
    const [updated] =
      await sql`UPDATE reports SET status=${status},handled_by=${viewer},handled_at=${at}
      WHERE id=${id(report[1])} AND status='open' RETURNING id`;
    if (!updated) fail(404);
    return json(ok);
  }
}
