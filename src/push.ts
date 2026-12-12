// Push to phones (Android, through Firebase Cloud Messaging's HTTP v1 API), so a share or a
// friend request reaches someone whose Lumen is closed. Each signed-in session can hold one
// push token (POST /push); a notification is pushed to the person's sessions whose device
// isn't connected live (those hear it on the socket and show it themselves).
//
// Off unless the Fly secret FCM_SERVICE_ACCOUNT holds a Firebase service account (its JSON, or
// that JSON in base64). Lumen signs its own OAuth token with it: no Google SDK.

import { createSign } from "node:crypto";
import { and, eq, isNotNull } from "drizzle-orm";
import { sessions } from "@lumen/shared/schema/server";
import type { Db } from "./db";

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface PushNotice {
  /** The notification's id: the phone's own copy of it uses the same tag, so it replaces, not doubles. */
  id: string;
  title: string;
  body: string;
  kind: string;
  pageId?: string | null | undefined;
  spaceId?: string | null | undefined;
}

export interface Pusher {
  /** Pushes to a person's phones, except the devices in `live`. */
  send(userId: string, notice: PushNotice, live: Set<string>): Promise<void>;
}

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_URL = "https://oauth2.googleapis.com/token";

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

export function readServiceAccount(raw: string | undefined): ServiceAccount | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw.trim(), "base64").toString("utf8");
    const sa = JSON.parse(text) as ServiceAccount;
    return sa.project_id && sa.client_email && sa.private_key ? sa : undefined;
  } catch {
    return undefined;
  }
}

/** The FCM v1 message for one phone. Data values must all be strings. */
export function fcmMessage(token: string, n: PushNotice) {
  const data: Record<string, string> = { kind: "notice", noticeKind: n.kind, notificationId: n.id };
  if (n.pageId) data.pageId = n.pageId;
  if (n.spaceId) data.spaceId = n.spaceId;
  return {
    message: {
      token,
      notification: { title: n.title, body: n.body },
      data,
      android: {
        priority: "high",
        notification: { channel_id: "notices", tag: `notice-${n.id}`, sound: "notify" },
      },
    },
  };
}

export function createPusher(db: Db, sa: ServiceAccount, fetchFn: typeof fetch = fetch): Pusher {
  let cached: { token: string; until: number } | undefined;

  async function accessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (cached && cached.until > now + 60) return cached.token;
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 }));
    const signature = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(sa.private_key).toString("base64url");
    const res = await fetchFn(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${signature}` }),
    });
    if (!res.ok) throw new Error(`FCM sign-in failed (${res.status})`);
    const body = (await res.json()) as { access_token: string; expires_in: number };
    cached = { token: body.access_token, until: now + body.expires_in };
    return cached.token;
  }

  const forget = (id: string) => db.update(sessions).set({ push_platform: null, push_token: null, push_device: null }).where(eq(sessions.id, id)).run();

  return {
    async send(userId, notice, live) {
      const phones = db
        .select({ id: sessions.id, token: sessions.push_token, device: sessions.push_device })
        .from(sessions)
        .where(and(eq(sessions.user_id, userId), isNotNull(sessions.push_token)))
        .all()
        .filter((s) => s.token && !(s.device && live.has(s.device)));
      if (!phones.length) return;
      const bearer = await accessToken();
      await Promise.all(
        phones.map(async (p) => {
          const res = await fetchFn(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
            method: "POST",
            headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
            body: JSON.stringify(fcmMessage(p.token!, notice)),
          }).catch(() => undefined);
          if (!res || res.ok) return;
          // The app was uninstalled or the token replaced: stop pushing to it.
          const text = await res.text().catch(() => "");
          if (res.status === 404 || /UNREGISTERED|registration-token-not-registered/.test(text)) forget(p.id);
          else if (res.status === 400 && /INVALID_ARGUMENT/.test(text) && /token/i.test(text)) forget(p.id);
          else console.warn("push failed", res.status, text.slice(0, 200));
        }),
      );
    },
  };
}

/** The pusher this server runs with, if FCM_SERVICE_ACCOUNT is set. */
export function pusherFromEnv(db: Db, env: Record<string, string | undefined> = process.env): Pusher | undefined {
  const sa = readServiceAccount(env.FCM_SERVICE_ACCOUNT);
  if (env.FCM_SERVICE_ACCOUNT && !sa) console.warn("FCM_SERVICE_ACCOUNT is set but isn't a service account: push is off");
  return sa ? createPusher(db, sa) : undefined;
}
