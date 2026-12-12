// Reading channels: friends reading one book together. Whoever starts one invites friends; the
// book (a page in their workspace) is shared with each as a viewer, and any member can invite
// more of their own friends. Everyone sees everyone's progress. One person's theme is the
// channel's: they send their look while reading, and members who follow it see it while they
// read the book. A member may suggest their own theme; the owner approves.
//
// Devices hear {type: "channels"} and fetch GET /channels.

import type { Hono } from "hono";
import { and, eq, inArray, or } from "drizzle-orm";
import {
  channelFollowSchema,
  channelInviteSchema,
  channelLookChangeSchema,
  channelProgressSchema,
  channelSuggestSchema,
  channelThemeSchema,
  createChannelSchema,
  uuidv7,
  type Channel,
  type ChannelLook,
  type ReadingStats,
} from "@lumen/shared";
import { channel_members, friendships, page_shares, reading_channels, users, type UserRow } from "@lumen/shared/schema/server";
import { createRegistry, loadGrants } from "./access";
import type { Db } from "./db";
import type { Hub } from "./live";
import type { NewNotification } from "./social";

type Env = { Variables: { user: UserRow; token: string } };
type ChannelRow = typeof reading_channels.$inferSelect;
type MemberRow = typeof channel_members.$inferSelect;

const publicUser = (u: UserRow) => ({ id: u.id, email: u.email, name: u.name });

export function mountChannels(app: Hono<Env>, db: Db, hub: Hub | undefined, note: (userId: string, n: NewNotification) => void) {
  const usersById = (ids: string[]) =>
    new Map((ids.length ? db.select().from(users).where(inArray(users.id, [...new Set(ids)])).all() : []).map((u) => [u.id, u]));

  const friendIds = (me: string) =>
    new Set(
      db
        .select()
        .from(friendships)
        .where(and(eq(friendships.status, "accepted"), or(eq(friendships.requester_id, me), eq(friendships.addressee_id, me))))
        .all()
        .map((f) => (f.requester_id === me ? f.addressee_id : f.requester_id)),
    );

  const membersOf = (ids: string[]) =>
    ids.length ? db.select().from(channel_members).where(inArray(channel_members.channel_id, ids)).all() : [];

  const memberOf = (channelId: string, userId: string) =>
    db.select().from(channel_members).where(and(eq(channel_members.channel_id, channelId), eq(channel_members.user_id, userId))).get();

  /** Everyone still in the channel (invited or reading), for live messages. */
  const audience = (channelId: string) =>
    db
      .select({ id: channel_members.user_id, status: channel_members.status })
      .from(channel_members)
      .where(eq(channel_members.channel_id, channelId))
      .all()
      .filter((m) => m.status !== "left")
      .map((m) => m.id);

  const tell = (channelId: string, extra: string[] = []) => hub?.notify([...audience(channelId), ...extra], { type: "channels" });

  function view(row: ChannelRow, members: MemberRow[], people: Map<string, UserRow>): Channel {
    return {
      id: row.id,
      page_id: row.page_id,
      space_id: row.space_id,
      title: row.title,
      owner_id: row.owner_id,
      theme_from: row.theme_from,
      look: (row.look as ChannelLook | null) ?? null,
      created_at: row.created_at,
      closed_at: row.closed_at ?? null,
      members: members.flatMap((m) => {
        const u = people.get(m.user_id);
        if (!u) return [];
        return [
          {
            user: publicUser(u),
            status: m.status,
            follow: m.follow,
            suggested: m.suggested_at != null,
            progress: m.progress,
            position: m.position ?? null,
            finished_at: m.finished_at ?? null,
            read_at: m.read_at ?? null,
          },
        ];
      }),
    };
  }

  function list(me: string): { channels: Channel[]; stats: ReadingStats } {
    const mine = db.select().from(channel_members).where(eq(channel_members.user_id, me)).all();
    const ids = mine.map((m) => m.channel_id);
    const rows = ids.length ? db.select().from(reading_channels).where(inArray(reading_channels.id, ids)).all() : [];
    const members = membersOf(ids);
    const people = usersById(members.map((m) => m.user_id));
    const byChannel = new Map<string, MemberRow[]>();
    for (const m of members) byChannel.set(m.channel_id, [...(byChannel.get(m.channel_id) ?? []), m]);

    // The counters: every channel you joined, closed or left ones too.
    const perFriend = new Map<string, { together: number; finished: number }>();
    let together = 0;
    let finished = 0;
    for (const own of mine) {
      if (own.joined_at == null) continue;
      const others = (byChannel.get(own.channel_id) ?? []).filter((m) => m.user_id !== me && m.joined_at != null);
      if (!others.length) continue;
      together++;
      const doneWith = own.finished_at != null ? others.filter((m) => m.finished_at != null) : [];
      if (doneWith.length) finished++;
      for (const o of others) {
        const f = perFriend.get(o.user_id) ?? { together: 0, finished: 0 };
        f.together++;
        if (doneWith.includes(o)) f.finished++;
        perFriend.set(o.user_id, f);
      }
    }
    const stats: ReadingStats = {
      together,
      finished,
      friends: [...perFriend]
        .flatMap(([id, f]) => {
          const u = people.get(id);
          return u ? [{ user: publicUser(u), ...f }] : [];
        })
        .sort((a, b) => b.together - a.together || b.finished - a.finished || a.user.name.localeCompare(b.user.name)),
    };

    const visible = new Set(mine.filter((m) => m.status !== "left").map((m) => m.channel_id));
    const channels = rows
      .filter((r) => visible.has(r.id))
      .sort((a, b) => b.created_at - a.created_at)
      .map((r) => view(r, byChannel.get(r.id) ?? [], people));
    return { channels, stats };
  }

  /** Shares the book with someone who can't read it yet, and remembers the channel did. */
  function grant(channel: ChannelRow, userId: string): boolean {
    const registry = createRegistry(db);
    if (registry.roleOn(loadGrants(db, userId), channel.page_id)) return false;
    db.insert(page_shares)
      .values({ page_id: channel.page_id, user_id: userId, space_id: channel.space_id, role: "viewer", added_at: Date.now() })
      .onConflictDoNothing()
      .run();
    hub?.notify([userId], { type: "access" });
    return true;
  }

  function revoke(channel: ChannelRow, m: MemberRow) {
    if (!m.shared_page) return;
    db.delete(page_shares).where(and(eq(page_shares.page_id, channel.page_id), eq(page_shares.user_id, m.user_id))).run();
    hub?.notify([m.user_id], { type: "access" });
  }

  function invite(channel: ChannelRow, by: UserRow, ids: string[]): string | null {
    const friends = friendIds(by.id);
    const strangers = ids.filter((id) => !friends.has(id));
    if (strangers.length) return "You can only invite your friends.";
    const now = Date.now();
    for (const id of new Set(ids)) {
      if (id === by.id) continue;
      const had = memberOf(channel.id, id);
      if (had && had.status !== "left") continue;
      const shared = grant(channel, id) || (had?.shared_page ?? false);
      if (had)
        db.update(channel_members)
          .set({ status: "invited", invited_by: by.id, shared_page: shared, created_at: now })
          .where(and(eq(channel_members.channel_id, channel.id), eq(channel_members.user_id, id)))
          .run();
      else
        db.insert(channel_members)
          .values({ channel_id: channel.id, user_id: id, status: "invited", invited_by: by.id, follow: true, progress: 0, created_at: now, shared_page: shared })
          .run();
      note(id, {
        kind: "channel_invite",
        title: `${by.name} wants to read with you`,
        body: `“${channel.title}” · join to read it together`,
        actorId: by.id,
        pageId: channel.page_id,
        spaceId: channel.space_id,
        channelId: channel.id,
      });
    }
    return null;
  }

  /** The channel and your place in it, or an error to send back. */
  function load(id: string, me: string, need: "member" | "joined" | "owner" = "member") {
    const channel = db.select().from(reading_channels).where(eq(reading_channels.id, id)).get();
    const own = channel && memberOf(id, me);
    if (!channel || !own || own.status === "left") return { error: "That reading channel is gone." as const, status: 404 as const };
    if (channel.closed_at && need !== "member") return { error: "That reading channel was closed." as const, status: 409 as const };
    if (need === "joined" && own.status !== "joined") return { error: "Join the channel first." as const, status: 403 as const };
    if (need === "owner" && channel.owner_id !== me) return { error: "Only the person who started it can do that." as const, status: 403 as const };
    return { channel, own };
  }

  const setMember = (channelId: string, userId: string, set: Partial<MemberRow>) =>
    db.update(channel_members).set(set).where(and(eq(channel_members.channel_id, channelId), eq(channel_members.user_id, userId))).run();

  const body = async (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => null);

  app.get("/channels", (c) => c.json(list(c.get("user").id)));

  app.post("/channels", async (c) => {
    const me = c.get("user");
    const parsed = createChannelSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "Pick a book and some friends." }, 400);
    const { page_id, title, friends } = parsed.data;
    const registry = createRegistry(db);
    const page = registry.get(page_id);
    if (!page || page.table_name !== "block" || !page.space_id || !registry.roleOn(loadGrants(db, me.id), page_id))
      return c.json({ error: "That book isn't on the server yet. Wait for it to sync, then try again." }, 404);
    let channel = db
      .select()
      .from(reading_channels)
      .where(and(eq(reading_channels.page_id, page_id), eq(reading_channels.owner_id, me.id)))
      .all()
      .find((r) => !r.closed_at);
    if (!channel) {
      const now = Date.now();
      channel = { id: uuidv7(), page_id, space_id: page.space_id, owner_id: me.id, title, theme_from: me.id, look: null, look_at: null, created_at: now, closed_at: null };
      db.insert(reading_channels).values(channel).run();
      db.insert(channel_members)
        .values({ channel_id: channel.id, user_id: me.id, status: "joined", follow: true, progress: 0, created_at: now, joined_at: now, shared_page: false })
        .run();
    }
    const error = invite(channel, me, friends);
    if (error) return c.json({ error }, 403);
    tell(channel.id);
    const fresh = list(me.id);
    return c.json({ channel: fresh.channels.find((x) => x.id === channel.id), ...fresh });
  });

  app.post("/channels/:id/invite", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "joined");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const parsed = channelInviteSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "Pick some friends." }, 400);
    const error = invite(got.channel, me, parsed.data.friends);
    if (error) return c.json({ error }, 403);
    tell(got.channel.id);
    return c.json(list(me.id));
  });

  app.post("/channels/:id/join", (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "member");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    if (got.channel.closed_at) return c.json({ error: "That reading channel was closed." }, 409);
    if (got.own.status === "invited") {
      setMember(got.channel.id, me.id, { status: "joined", joined_at: got.own.joined_at ?? Date.now() });
      note(got.channel.owner_id, {
        kind: "channel_joined",
        title: `${me.name} is reading with you`,
        body: `“${got.channel.title}”`,
        actorId: me.id,
        pageId: got.channel.page_id,
        spaceId: got.channel.space_id,
        channelId: got.channel.id,
      });
    }
    tell(got.channel.id);
    return c.json(list(me.id));
  });

  /** Declines an invite or leaves. When the person who started it leaves, the channel closes. */
  app.post("/channels/:id/leave", (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "member");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const { channel, own } = got;
    const everyone = audience(channel.id);
    if (channel.owner_id === me.id) {
      db.update(reading_channels).set({ closed_at: Date.now() }).where(eq(reading_channels.id, channel.id)).run();
      for (const m of membersOf([channel.id])) if (m.status !== "left") revoke(channel, m);
      setMember(channel.id, me.id, { status: "left" });
    } else {
      revoke(channel, own);
      setMember(channel.id, me.id, { status: "left", suggested_at: null });
      // Their theme can't stay the channel's once they're gone.
      if (channel.theme_from === me.id)
        db.update(reading_channels).set({ theme_from: channel.owner_id, look: null, look_at: null }).where(eq(reading_channels.id, channel.id)).run();
    }
    hub?.notify(everyone, { type: "channels" });
    return c.json(list(me.id));
  });

  app.post("/channels/:id/progress", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "joined");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const parsed = channelProgressSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid progress" }, 400);
    const { progress, position, finished } = parsed.data;
    const justFinished = finished && got.own.finished_at == null;
    setMember(got.channel.id, me.id, {
      progress,
      position: position ?? got.own.position,
      read_at: Date.now(),
      ...(justFinished ? { finished_at: Date.now() } : {}),
    });
    if (justFinished)
      for (const id of audience(got.channel.id))
        if (id !== me.id)
          note(id, {
            kind: "channel_finished",
            title: `${me.name} finished “${got.channel.title}”`,
            body: "Your reading channel",
            actorId: me.id,
            pageId: got.channel.page_id,
            spaceId: got.channel.space_id,
            channelId: got.channel.id,
          });
    tell(got.channel.id);
    return c.json({ ok: true });
  });

  app.post("/channels/:id/look", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "joined");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    if (got.channel.theme_from !== me.id) return c.json({ error: "The channel shows someone else's theme." }, 403);
    const parsed = channelLookChangeSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid look" }, 400);
    db.update(reading_channels).set({ look: parsed.data.look, look_at: Date.now() }).where(eq(reading_channels.id, got.channel.id)).run();
    tell(got.channel.id);
    return c.json({ ok: true });
  });

  app.post("/channels/:id/follow", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "member");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const parsed = channelFollowSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    setMember(got.channel.id, me.id, { follow: parsed.data.follow });
    tell(got.channel.id);
    return c.json(list(me.id));
  });

  app.post("/channels/:id/suggest", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "joined");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const parsed = channelSuggestSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    if (got.channel.owner_id === me.id) return c.json({ error: "You started it: share yours from the theme menu." }, 400);
    setMember(got.channel.id, me.id, { suggested_at: parsed.data.on ? Date.now() : null });
    if (parsed.data.on && got.own.suggested_at == null)
      note(got.channel.owner_id, {
        kind: "channel_suggestion",
        title: `${me.name} suggests everyone reads in their theme`,
        body: `“${got.channel.title}” · approve it in the channel`,
        actorId: me.id,
        pageId: got.channel.page_id,
        spaceId: got.channel.space_id,
        channelId: got.channel.id,
      });
    tell(got.channel.id);
    return c.json(list(me.id));
  });

  /** The owner picks whose theme the channel shows: approving a suggestion, or taking it back. */
  app.post("/channels/:id/theme", async (c) => {
    const me = c.get("user");
    const got = load(c.req.param("id"), me.id, "owner");
    if ("error" in got) return c.json({ error: got.error }, got.status);
    const parsed = channelThemeSchema.safeParse(await body(c));
    if (!parsed.success) return c.json({ error: "invalid request" }, 400);
    const from = parsed.data.from;
    const target = memberOf(got.channel.id, from);
    if (!target || target.status !== "joined") return c.json({ error: "They aren't reading in this channel." }, 400);
    db.update(reading_channels).set({ theme_from: from, look: null, look_at: null }).where(eq(reading_channels.id, got.channel.id)).run();
    // One suggestion answered: the others stay waiting.
    setMember(got.channel.id, from, { suggested_at: null });
    if (from !== me.id)
      note(from, {
        kind: "channel_theme",
        title: `${me.name} approved your theme`,
        body: `Everyone reading “${got.channel.title}” sees your theme now`,
        actorId: me.id,
        pageId: got.channel.page_id,
        spaceId: got.channel.space_id,
        channelId: got.channel.id,
      });
    tell(got.channel.id);
    return c.json(list(me.id));
  });
}

/** For account deletion: channels they started close, and they leave the others. */
export function forgetChannels(db: Db, userId: string) {
  const owned = db.select().from(reading_channels).where(eq(reading_channels.owner_id, userId)).all();
  for (const ch of owned) {
    for (const m of db.select().from(channel_members).where(eq(channel_members.channel_id, ch.id)).all())
      if (m.shared_page) db.delete(page_shares).where(and(eq(page_shares.page_id, ch.page_id), eq(page_shares.user_id, m.user_id))).run();
    db.delete(channel_members).where(eq(channel_members.channel_id, ch.id)).run();
    db.delete(reading_channels).where(eq(reading_channels.id, ch.id)).run();
  }
  db.update(reading_channels).set({ look: null }).where(eq(reading_channels.theme_from, userId)).run();
  const theirs = db.select().from(channel_members).where(eq(channel_members.user_id, userId)).all();
  for (const m of theirs) {
    const ch = db.select().from(reading_channels).where(eq(reading_channels.id, m.channel_id)).get();
    if (ch?.theme_from === userId) db.update(reading_channels).set({ theme_from: ch.owner_id }).where(eq(reading_channels.id, ch.id)).run();
  }
  db.delete(channel_members).where(eq(channel_members.user_id, userId)).run();
}
