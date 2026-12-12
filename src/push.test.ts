import { describe, expect, it } from "bun:test";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { eq } from "drizzle-orm";
import { sessions } from "@lumen/shared/schema/server";
import { createApp } from "./app";
import { openDb } from "./db";
import type { Hub } from "./live";
import { createPusher, readServiceAccount } from "./push";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { project_id: "lumen-test", client_email: "push@lumen-test.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };

function setup(live = new Set<string>()) {
  const db = openDb(":memory:");
  const calls: { url: string; body: string; auth?: string }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), auth: (init.headers as Record<string, string>).authorization });
    if (url.includes("oauth2")) return Response.json({ access_token: "at-1", expires_in: 3600 });
    if (String(init.body).includes("gone-token")) return new Response(JSON.stringify({ error: { status: "NOT_FOUND", details: [{ errorCode: "UNREGISTERED" }] } }), { status: 404 });
    return Response.json({ name: "projects/lumen-test/messages/1" });
  }) as unknown as typeof fetch;
  const hub = { notify: () => {}, devices: () => live, disconnect: () => {} } as unknown as Hub;
  const { app } = createApp(db, { hub, push: createPusher(db, SA, fakeFetch) });
  const call = async (token: string | null, method: string, path: string, body?: unknown) => {
    const res = await app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };
  const signUp = async (email: string) =>
    (await call(null, "POST", "/auth/signup", { email, password: "correct horse", name: email.split("@")[0], device_name: "phone" })).body as { token: string; user: { id: string } };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { db, calls, call, signUp, settle };
}

describe("push", () => {
  it("reads a service account as JSON or base64", () => {
    expect(readServiceAccount(JSON.stringify(SA))?.project_id).toBe("lumen-test");
    expect(readServiceAccount(Buffer.from(JSON.stringify(SA)).toString("base64"))?.client_email).toBe(SA.client_email);
    expect(readServiceAccount("nope")).toBeUndefined();
    expect(readServiceAccount(undefined)).toBeUndefined();
  });

  it("pushes a friend request to the other person's phone, signed and tagged", async () => {
    const api = setup();
    const a = await api.signUp("a@lumen.test");
    const b = await api.signUp("b@lumen.test");
    expect((await api.call(b.token, "POST", "/push", { platform: "android", token: "fcm-token-b", device_id: "b-phone" })).status).toBe(200);
    expect((await api.call(null, "POST", "/push", { platform: "android", token: "x".repeat(20), device_id: "d" })).status).toBe(401);

    await api.call(a.token, "POST", "/friends", { email: "b@lumen.test" });
    await api.settle();
    const [auth, send] = api.calls;
    expect(api.calls).toHaveLength(2);
    // The OAuth assertion is a JWT signed with the service account's key.
    const assertion = new URLSearchParams(auth!.body).get("assertion")!;
    const [h, c, s] = assertion.split(".");
    expect(createVerify("RSA-SHA256").update(`${h}.${c}`).verify(publicKey, Buffer.from(s!, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(c!, "base64url").toString()).iss).toBe(SA.client_email);

    expect(send!.url).toBe("https://fcm.googleapis.com/v1/projects/lumen-test/messages:send");
    expect(send!.auth).toBe("Bearer at-1");
    const msg = JSON.parse(send!.body).message;
    expect(msg.token).toBe("fcm-token-b");
    expect(msg.notification.title).toContain("a");
    expect(msg.android.notification.channel_id).toBe("notices");
    expect(msg.android.notification.tag).toBe(`notice-${msg.data.notificationId}`);
    expect(Object.values(msg.data).every((v) => typeof v === "string")).toBe(true);
  });

  it("skips phones connected live, and nobody without a token", async () => {
    const api = setup(new Set(["b-phone"]));
    const a = await api.signUp("a@lumen.test");
    const b = await api.signUp("b@lumen.test");
    await api.call(b.token, "POST", "/push", { platform: "android", token: "fcm-token-b", device_id: "b-phone" });
    await api.call(a.token, "POST", "/friends", { email: "b@lumen.test" });
    await api.settle();
    expect(api.calls).toHaveLength(0);
  });

  it("forgets a token FCM no longer knows, and on DELETE /push", async () => {
    const api = setup();
    const a = await api.signUp("a@lumen.test");
    const b = await api.signUp("b@lumen.test");
    await api.call(b.token, "POST", "/push", { platform: "android", token: "gone-token", device_id: "b-phone" });
    await api.call(a.token, "POST", "/friends", { email: "b@lumen.test" });
    await api.settle();
    const row = api.db.select().from(sessions).where(eq(sessions.user_id, b.user.id)).get();
    expect(row?.push_token).toBeNull();

    await api.call(a.token, "POST", "/push", { platform: "android", token: "fcm-token-a", device_id: "a-phone" });
    expect(api.db.select().from(sessions).where(eq(sessions.user_id, a.user.id)).get()?.push_token).toBe("fcm-token-a");
    await api.call(a.token, "DELETE", "/push");
    expect(api.db.select().from(sessions).where(eq(sessions.user_id, a.user.id)).get()?.push_token).toBeNull();
  });

  it("moves a token to the newest session that registers it", async () => {
    const api = setup();
    const a1 = await api.signUp("a@lumen.test");
    const a2 = (await api.call(null, "POST", "/auth/login", { email: "a@lumen.test", password: "correct horse", device_name: "phone" })).body as { token: string };
    await api.call(a1.token, "POST", "/push", { platform: "android", token: "fcm-token-a", device_id: "p" });
    await api.call(a2.token, "POST", "/push", { platform: "android", token: "fcm-token-a", device_id: "p" });
    const rows = api.db.select().from(sessions).all().filter((s) => s.push_token === "fcm-token-a");
    expect(rows).toHaveLength(1);
  });
});
