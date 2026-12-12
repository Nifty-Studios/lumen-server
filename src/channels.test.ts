import { describe, expect, it } from "bun:test";
import { formatHlc, type ChannelList, type Json, type LiveMessage, type LumenNotification, type Op, type PullResponse } from "@lumen/shared";
import { createApp } from "./app";
import { memoryStore } from "./files";
import { openDb } from "./db";
import type { Hub } from "./live";

function setup() {
  const db = openDb(":memory:");
  const sent: { users: string[]; msg: LiveMessage }[] = [];
  const hub = { notify: (users: Iterable<string>, msg: LiveMessage) => sent.push({ users: [...users], msg }), disconnect: () => {} } as unknown as Hub;
  const { app } = createApp(db, { hub, files: memoryStore() });
  const call = async <T>(token: string, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as T };
  };
  const signUp = async (email: string, name: string) => {
    const res = await app.request("/auth/signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "correct horse", name, device_name: "test" }),
    });
    return (await res.json()) as { token: string; user: { id: string } };
  };
  return { db, call, signUp, sent };
}

let wall = 1;
const ops = (table: Op["table"], id: string, fields: Record<string, Json>, device: string): Op[] =>
  Object.entries(fields).map(([k, v]) => ({
    id: crypto.randomUUID(),
    table,
    record_id: id,
    path: [k],
    value: v,
    hlc: formatHlc({ wall: wall++, counter: 0, deviceId: device }),
    device_id: device,
  }));

type Api = ReturnType<typeof setup>;
const befriend = async (api: Api, a: string, b: string, bEmail: string) => {
  await api.call(a, "POST", "/friends", { email: bEmail });
  const inbox = await api.call<{ notifications: LumenNotification[] }>(b, "GET", "/notifications?v=3");
  await api.call(b, "POST", `/friends/${inbox.body.notifications.find((n) => n.kind === "friend_request")!.friendship_id}/accept`);
};

/** Ada has a book B in her workspace S; Ada, Ben and Cy are all friends with Ada, Ben with Cy. */
async function world() {
  const api = setup();
  const ada = await api.signUp("ada@lumen.test", "Ada");
  const ben = await api.signUp("ben@lumen.test", "Ben");
  const cy = await api.signUp("cy@lumen.test", "Cy");
  const dee = await api.signUp("dee@lumen.test", "Dee");
  const book = [
    ...ops("space", "S", { name: "Home", pages: [], alive: true }, "a1"),
    ...ops("block", "B", { space_id: "S", parent_id: "S", parent_table: "space", type: "page", alive: true, properties: { title: [{ text: "River" }] } }, "a1"),
  ];
  await api.call(ada.token, "POST", "/sync/push", { device_id: "a1", ops: book });
  await befriend(api, ada.token, ben.token, "ben@lumen.test");
  await befriend(api, ada.token, cy.token, "cy@lumen.test");
  await befriend(api, ben.token, cy.token, "cy@lumen.test");
  return { api, ada, ben, cy, dee };
}

const channels = async (api: Api, token: string) => (await api.call<ChannelList>(token, "GET", "/channels")).body;
const canRead = async (api: Api, token: string) =>
  (await api.call<PullResponse>(token, "GET", "/sync/pull?since=0&device_id=x")).body.ops.some((o) => o.record_id === "B");

describe("reading channels", () => {
  it("shares the book with invited friends, and only with friends", async () => {
    const { api, ada, ben, dee } = await world();
    expect((await api.call(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [dee.user.id] })).status).toBe(403);
    expect((await api.call(ada.token, "POST", "/channels", { page_id: "nope", title: "River", friends: [] })).status).toBe(404);

    const made = await api.call<ChannelList & { channel: { id: string } }>(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [ben.user.id] });
    expect(made.status).toBe(200);
    const id = made.body.channel.id;
    expect(await canRead(api, ben.token)).toBe(true);
    const invite = (await api.call<{ notifications: LumenNotification[] }>(ben.token, "GET", "/notifications?v=3")).body.notifications[0]!;
    expect(invite).toMatchObject({ kind: "channel_invite", channel_id: id, page_id: "B", title: "Ada wants to read with you" });
    // Apps before 3.0 never see kinds they can't read.
    expect((await api.call<{ notifications: LumenNotification[] }>(ben.token, "GET", "/notifications")).body.notifications.some((n) => n.kind === "channel_invite")).toBe(false);

    // Starting again on the same book reuses the channel.
    const again = await api.call<{ channel: { id: string } }>(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [] });
    expect(again.body.channel.id).toBe(id);
    expect((await channels(api, ben.token)).channels[0]!.members.map((m) => [m.user.name, m.status])).toEqual([["Ada", "joined"], ["Ben", "invited"]]);
  });

  it("lets members invite their own friends, share progress, and counts what was read together", async () => {
    const { api, ada, ben, cy } = await world();
    const id = (await api.call<{ channel: { id: string } }>(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [ben.user.id] })).body.channel.id;
    expect((await api.call(ben.token, "POST", `/channels/${id}/invite`, { friends: [cy.user.id] })).status).toBe(403); // not joined yet
    await api.call(ben.token, "POST", `/channels/${id}/join`);
    expect((await api.call(ben.token, "POST", `/channels/${id}/invite`, { friends: [cy.user.id] })).status).toBe(200);
    await api.call(cy.token, "POST", `/channels/${id}/join`);

    await api.call(ben.token, "POST", `/channels/${id}/progress`, { progress: 0.4, position: "Page 40 of 100" });
    const seen = (await channels(api, ada.token)).channels[0]!.members.find((m) => m.user.name === "Ben")!;
    expect(seen).toMatchObject({ progress: 0.4, position: "Page 40 of 100", finished_at: null });

    await api.call(ben.token, "POST", `/channels/${id}/progress`, { progress: 1, finished: true });
    expect((await api.call<{ notifications: LumenNotification[] }>(ada.token, "GET", "/notifications?v=3")).body.notifications[0]).toMatchObject({ kind: "channel_finished" });
    let stats = (await channels(api, ada.token)).stats;
    expect(stats).toMatchObject({ together: 1, finished: 0 });
    await api.call(ada.token, "POST", `/channels/${id}/progress`, { progress: 1, finished: true });
    stats = (await channels(api, ada.token)).stats;
    expect(stats.together).toBe(1);
    expect(stats.finished).toBe(1);
    expect(stats.friends.map((f) => [f.user.name, f.together, f.finished])).toEqual([["Ben", 1, 1], ["Cy", 1, 0]]);

    // Leaving takes the book back, and the counters stay.
    await api.call(cy.token, "POST", `/channels/${id}/leave`);
    expect(await canRead(api, cy.token)).toBe(false);
    expect((await channels(api, cy.token)).channels).toEqual([]);
    expect((await channels(api, cy.token)).stats.together).toBe(1);
  });

  it("shows one person's theme: members can decline it, suggest theirs, and the owner approves", async () => {
    const { api, ada, ben } = await world();
    const id = (await api.call<{ channel: { id: string } }>(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [ben.user.id] })).body.channel.id;
    await api.call(ben.token, "POST", `/channels/${id}/join`);
    const look = { scene: "medieval", weather: "snow", time: "live", shuffle: true };
    expect((await api.call(ben.token, "POST", `/channels/${id}/look`, { look })).status).toBe(403);
    await api.call(ada.token, "POST", `/channels/${id}/look`, { look });
    expect((await channels(api, ben.token)).channels[0]).toMatchObject({ theme_from: ada.user.id, look });

    await api.call(ben.token, "POST", `/channels/${id}/follow`, { follow: false });
    expect((await channels(api, ada.token)).channels[0]!.members.find((m) => m.user.name === "Ben")!.follow).toBe(false);

    await api.call(ben.token, "POST", `/channels/${id}/suggest`, { on: true });
    expect((await api.call<{ notifications: LumenNotification[] }>(ada.token, "GET", "/notifications?v=3")).body.notifications[0]).toMatchObject({ kind: "channel_suggestion" });
    expect((await api.call(ben.token, "POST", `/channels/${id}/theme`, { from: ben.user.id })).status).toBe(403);
    await api.call(ada.token, "POST", `/channels/${id}/theme`, { from: ben.user.id });
    const after = (await channels(api, ada.token)).channels[0]!;
    expect(after).toMatchObject({ theme_from: ben.user.id, look: null });
    expect(after.members.find((m) => m.user.name === "Ben")!.suggested).toBe(false);
    expect((await api.call(ben.token, "POST", `/channels/${id}/look`, { look })).status).toBe(200);

    // When the owner leaves the channel closes and the book goes back.
    await api.call(ada.token, "POST", `/channels/${id}/leave`);
    expect(await canRead(api, ben.token)).toBe(false);
    expect((await channels(api, ben.token)).channels[0]!.closed_at).not.toBeNull();
  });

  it("deleting an account closes the channels it started", async () => {
    const { api, ada, ben } = await world();
    await api.call(ada.token, "POST", "/channels", { page_id: "B", title: "River", friends: [ben.user.id] });
    expect((await api.call(ada.token, "POST", "/auth/delete-account", { password: "correct horse" })).status).toBe(200);
    expect((await channels(api, ben.token)).channels).toEqual([]);
  });
});
