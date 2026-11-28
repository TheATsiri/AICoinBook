import {
  blocked,
  canView,
  fail,
  friends,
  id,
  json,
  notify,
  ok,
  option,
  str,
} from "./shared.ts";
import type { Db } from "./shared.ts";
import type { Context } from "./handler.ts";

const privacyDefaults = {
  profile_visibility: "members",
  posts_visibility: "members",
  online_visibility: "friends",
};

async function lockPair(sql: Db, first: number, second: number) {
  const key = `social:${Math.min(first, second)}:${Math.max(first, second)}`;
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${key},0))`;
}

async function activeFriend(sql: Db, viewer: number, other: number) {
  return !await blocked(sql, viewer, other) &&
    await friends(sql, viewer, other);
}

export async function social(
  { sql, user, path, method, at, data, query }: Context,
) {
  const viewer = user.id;
  if (path === "/api/privacy") {
    if (method === "GET") {
      const [privacy] =
        await sql`SELECT profile_visibility,posts_visibility,online_visibility FROM privacy_settings WHERE user_id=${viewer}`;
      return json({ privacy: privacy ?? privacyDefaults });
    }
    if (method === "POST") {
      const privacy = {
        profile_visibility: option(data.profile_visibility, [
          "members",
          "friends",
          "private",
        ]),
        posts_visibility: option(data.posts_visibility, ["members", "friends"]),
        online_visibility: option(data.online_visibility, [
          "friends",
          "hidden",
        ]),
      };
      await sql`INSERT INTO privacy_settings ${
        sql({ user_id: viewer, ...privacy, updated_at: at })
      }
        ON CONFLICT(user_id) DO UPDATE SET profile_visibility=excluded.profile_visibility,
        posts_visibility=excluded.posts_visibility,online_visibility=excluded.online_visibility,updated_at=excluded.updated_at`;
      return json({ privacy });
    }
  }
  if (path === "/api/profile") {
    if (method === "GET") {
      const [profile] =
        await sql`SELECT bio,location,created_at FROM profiles WHERE user_id=${viewer}`;
      const [stats] =
        await sql`SELECT count(*) coin_count,count(DISTINCT collection_name) collection_count FROM coin_items WHERE user_id=${viewer}`;
      return json({ profile: { ...user, ...profile }, stats });
    }
    if (method === "POST") {
      const display_name = str(data.display_name, 2, 60);
      const bio = str(data.bio ?? "", 0, 280);
      const location = str(data.location ?? "", 0, 80);
      await sql`UPDATE users SET display_name=${display_name} WHERE id=${viewer}`;
      await sql`INSERT INTO profiles(user_id,bio,location,created_at) VALUES(${viewer},${bio},${location},${at})
        ON CONFLICT(user_id) DO UPDATE SET bio=excluded.bio,location=excluded.location`;
      return json({ profile: { ...user, display_name, bio, location } });
    }
  }
  const member = /^\/api\/users\/(\d+)\/(profile|friendship)$/.exec(path);
  if (method === "GET" && member) {
    const other = id(member[1]);
    if (member[2] === "profile") {
      if (!await canView(sql, viewer, other)) fail(404);
      const isFriend = await friends(sql, viewer, other);
      const [profile] =
        await sql`SELECT u.id,u.display_name,p.bio,p.location,u.created_at member_since,
        (SELECT count(DISTINCT c.collection_name) FROM coin_items c WHERE c.user_id=u.id
          AND (c.visibility='public' OR (${isFriend} AND c.visibility='friends'))) shared_collection_count
        FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE u.id=${other}`;
      if (!profile) fail(404);
      return json({ profile });
    }
    if (viewer === other) return json({ status: "self" });
    if (await blocked(sql, viewer, other)) return json({ status: "blocked" });
    const [relation] = await sql`SELECT id,sender_id,status FROM friend_requests
      WHERE (sender_id=${viewer} AND recipient_id=${other}) OR (sender_id=${other} AND recipient_id=${viewer})
      ORDER BY CASE status WHEN 'accepted' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END LIMIT 1`;
    if (relation?.status === "accepted") return json({ status: "friends" });
    if (relation?.status === "pending") {
      return json({
        status: relation.sender_id === viewer
          ? "pending_outgoing"
          : "pending_incoming",
        request_id: relation.id,
      });
    }
    return json({ status: "none" });
  }
  if (method === "GET" && path === "/api/users") {
    const term = (query.get("q") ?? "").trim().slice(0, 60);
    if (term.length < 2) return json({ users: [] });
    return json({
      users:
        await sql`SELECT id,display_name FROM users WHERE id<>${viewer} AND display_name ILIKE ${`%${term}%`}
      AND NOT EXISTS (SELECT 1 FROM friend_requests f WHERE f.status IN ('pending','accepted') AND
        ((f.sender_id=users.id AND f.recipient_id=${viewer}) OR (f.sender_id=${viewer} AND f.recipient_id=users.id)))
      AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id=${viewer} AND b.blocked_id=users.id)
        OR (b.blocker_id=users.id AND b.blocked_id=${viewer})) ORDER BY display_name LIMIT 20`,
    });
  }
  if (path === "/api/blocks") {
    if (method === "GET") {
      return json({
        blocks:
          await sql`SELECT u.id user_id,u.display_name,b.created_at FROM user_blocks b
        JOIN users u ON u.id=b.blocked_id WHERE b.blocker_id=${viewer} ORDER BY u.display_name`,
      });
    }
    if (method === "POST") {
      const other = id(data.user_id);
      if (other === viewer) {
        fail(400, "Δεν μπορείς να αποκλείσεις τον εαυτό σου.");
      }
      await lockPair(sql, viewer, other);
      if (!(await sql`SELECT 1 FROM users WHERE id=${other}`).length) fail(404);
      await sql`INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(${viewer},${other},${at}) ON CONFLICT DO NOTHING`;
      await sql`DELETE FROM friend_requests WHERE status='pending' AND
        ((sender_id=${viewer} AND recipient_id=${other}) OR (sender_id=${other} AND recipient_id=${viewer}))`;
      return json(ok);
    }
  }
  const removal = /^\/api\/(blocks|friends)\/(\d+)$/.exec(path);
  if (method === "DELETE" && removal) {
    const other = id(removal[2]);
    await lockPair(sql, viewer, other);
    if (removal[1] === "blocks") {
      await sql`DELETE FROM user_blocks WHERE blocker_id=${viewer} AND blocked_id=${other}`;
    } else {
      const removed =
        await sql`DELETE FROM friend_requests WHERE status='accepted' AND
        ((sender_id=${viewer} AND recipient_id=${other}) OR (sender_id=${other} AND recipient_id=${viewer})) RETURNING id`;
      if (!removed.length) fail(404);
    }
    return json(ok);
  }
  if (method === "GET" && path === "/api/friends") {
    const rows = await sql`SELECT DISTINCT u.id,u.display_name,u.last_seen,
      coalesce(p.online_visibility,'friends') online_visibility FROM friend_requests f
      JOIN users u ON u.id=CASE WHEN f.sender_id=${viewer} THEN f.recipient_id ELSE f.sender_id END
      LEFT JOIN privacy_settings p ON p.user_id=u.id WHERE (f.sender_id=${viewer} OR f.recipient_id=${viewer})
      AND f.status='accepted' AND NOT EXISTS (SELECT 1 FROM user_blocks b
      WHERE (b.blocker_id=${viewer} AND b.blocked_id=u.id) OR (b.blocker_id=u.id AND b.blocked_id=${viewer})) ORDER BY u.display_name`;
    return json({
      friends: rows.map((row) => ({
        ...row,
        last_seen: row.online_visibility === "hidden" ? 0 : row.last_seen,
        online: row.online_visibility !== "hidden" && row.last_seen > at - 300,
      })),
    });
  }
  if (path === "/api/friends/requests") {
    if (method === "GET") {
      return json({
        requests:
          await sql`SELECT f.id,u.id user_id,u.display_name,f.created_at FROM friend_requests f
        JOIN users u ON u.id=f.sender_id WHERE f.recipient_id=${viewer} AND f.status='pending'
        ORDER BY f.created_at DESC`,
      });
    }
    if (method === "POST") {
      const other = id(data.user_id);
      if (other === viewer) fail(400, "Μη έγκυρο αίτημα φιλίας.");
      await lockPair(sql, viewer, other);
      if (!(await sql`SELECT 1 FROM users WHERE id=${other}`).length) fail(404);
      if (await blocked(sql, viewer, other)) {
        fail(403, "Δεν μπορεί να σταλεί αίτημα σε αυτό το μέλος.");
      }
      if (
        (await sql`SELECT 1 FROM friend_requests WHERE sender_id=${other} AND recipient_id=${viewer}
        AND status IN ('pending','accepted')`).length
      ) fail(409, "Υπάρχει ήδη αίτημα φιλίας.");
      const [request] =
        await sql`INSERT INTO friend_requests(sender_id,recipient_id,created_at) VALUES(${viewer},${other},${at})
        ON CONFLICT(sender_id,recipient_id) DO UPDATE SET status='pending',created_at=excluded.created_at
        WHERE friend_requests.status='declined' RETURNING id`;
      if (request) {
        await notify(sql, other, viewer, "friend_request", request.id, at);
      }
      return json(ok, 201);
    }
  }
  const decision = /^\/api\/friends\/requests\/(\d+)\/(accept|decline)$/.exec(
    path,
  );
  if (method === "POST" && decision) {
    const requestId = id(decision[1]);
    const [request] =
      await sql`SELECT sender_id FROM friend_requests WHERE id=${requestId} AND recipient_id=${viewer}`;
    if (!request) fail(404);
    await lockPair(sql, viewer, request.sender_id);
    if (await blocked(sql, viewer, request.sender_id)) fail(404);
    const status = decision[2] === "accept" ? "accepted" : "declined";
    const [updated] = await sql`UPDATE friend_requests SET status=${status}
      WHERE id=${requestId} AND recipient_id=${viewer} AND status='pending' RETURNING id`;
    if (!updated) fail(404);
    if (status === "accepted") {
      await notify(
        sql,
        request.sender_id,
        viewer,
        "friend_accepted",
        requestId,
        at,
      );
    }
    return json({ ...ok, status });
  }
  if (path === "/api/conversations") {
    if (method === "GET") {
      return json({
        conversations:
          await sql`SELECT c.id,u.id other_user_id,u.display_name,latest.body last_message,
        latest.created_at last_message_at,(SELECT count(*) FROM messages m WHERE m.conversation_id=c.id
          AND m.sender_id<>${viewer} AND m.read_at IS NULL) unread_count
        FROM conversations c JOIN users u ON u.id=CASE WHEN c.user_a=${viewer} THEN c.user_b ELSE c.user_a END
        LEFT JOIN LATERAL (SELECT body,created_at FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) latest ON true
        WHERE (c.user_a=${viewer} OR c.user_b=${viewer}) AND EXISTS(SELECT 1 FROM friend_requests f WHERE f.status='accepted'
          AND ((f.sender_id=${viewer} AND f.recipient_id=u.id) OR (f.sender_id=u.id AND f.recipient_id=${viewer})))
        AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=${viewer} AND b.blocked_id=u.id)
          OR (b.blocker_id=u.id AND b.blocked_id=${viewer})) ORDER BY coalesce(latest.created_at,c.created_at) DESC`,
      });
    }
    if (method === "POST") {
      const other = id(data.user_id);
      if (other === viewer) fail(400, "Μη έγκυρο μέλος.");
      await lockPair(sql, viewer, other);
      if (!await activeFriend(sql, viewer, other)) {
        fail(403, "Η συνομιλία είναι διαθέσιμη μόνο μεταξύ φίλων.");
      }
      const [a, b] = [Math.min(viewer, other), Math.max(viewer, other)];
      await sql`INSERT INTO conversations(user_a,user_b,created_at) VALUES(${a},${b},${at}) ON CONFLICT DO NOTHING`;
      const [conversation] =
        await sql`SELECT id FROM conversations WHERE user_a=${a} AND user_b=${b}`;
      return json({ conversation_id: conversation.id });
    }
  }
  const messages = /^\/api\/conversations\/(\d+)\/messages$/.exec(path);
  if (messages && (method === "GET" || method === "POST")) {
    const conversation = id(messages[1]);
    const [row] =
      await sql`SELECT user_a,user_b FROM conversations WHERE id=${conversation} AND (user_a=${viewer} OR user_b=${viewer})`;
    if (!row) fail(404);
    const other = viewer === row.user_a ? row.user_b : row.user_a;
    await lockPair(sql, viewer, other);
    if (!await activeFriend(sql, viewer, other)) fail(404);
    if (method === "GET") {
      await sql`UPDATE messages SET read_at=${at} WHERE conversation_id=${conversation} AND sender_id<>${viewer} AND read_at IS NULL`;
      await sql`UPDATE notifications SET read_at=${at}
        WHERE user_id=${viewer} AND kind='message' AND target_id=${conversation} AND read_at IS NULL`;
      const rows =
        await sql`SELECT m.id,m.sender_id,m.body,m.created_at,u.display_name FROM messages m JOIN users u ON u.id=m.sender_id
        WHERE m.conversation_id=${conversation} ORDER BY m.id DESC LIMIT 100`;
      return json({ messages: rows.reverse() });
    }
    const body = str(data.body, 1, 2000);
    const [message] =
      await sql`INSERT INTO messages(conversation_id,sender_id,body,created_at)
      VALUES(${conversation},${viewer},${body},${at}) RETURNING id,sender_id,body,created_at`;
    await notify(sql, other, viewer, "message", conversation, at);
    return json(
      { message: { ...message, display_name: user.display_name } },
      201,
    );
  }
  if (method === "GET" && path === "/api/notifications") {
    const allowed =
      sql`n.user_id=${viewer} AND NOT EXISTS(SELECT 1 FROM user_blocks b
      WHERE (b.blocker_id=${viewer} AND b.blocked_id=n.actor_id) OR (b.blocker_id=n.actor_id AND b.blocked_id=${viewer}))`;
    const notifications =
      await sql`SELECT n.id,n.kind,n.target_id,n.created_at,n.read_at,u.id actor_id,u.display_name actor_name
      FROM notifications n LEFT JOIN users u ON u.id=n.actor_id WHERE ${allowed} ORDER BY n.created_at DESC,n.id DESC LIMIT 60`;
    const [{ count }] =
      await sql`SELECT count(*) FROM notifications n WHERE ${allowed} AND n.read_at IS NULL`;
    return json({ notifications, unread_count: count });
  }
  if (method === "POST" && path === "/api/notifications/read") {
    await sql`UPDATE notifications SET read_at=${at} WHERE user_id=${viewer} AND read_at IS NULL`;
    return json(ok);
  }
}
