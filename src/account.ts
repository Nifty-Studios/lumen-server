// Deleting an account, for good. App stores require it (in the app and on the web), and it is
// what people expect: everything the server keeps for the person goes.
//
// - Workspaces they own: every op, record, membership, page share, invite, notification and
//   file in them. Other members lose access (their devices keep the copy they have, as with
//   any workspace they are removed from).
// - Their place in other people's workspaces: memberships and page shares. What they wrote
//   there stays, as part of that workspace (its owner's notes now).
// - Their sessions (devices and AI links), friendships, notifications (theirs, and the ones
//   they caused), invites they sent, dictionary words, profile, and the account itself.

import { eq, inArray, or } from "drizzle-orm";
import {
  channel_members,
  dictionary_words,
  files,
  friendships,
  invites,
  notifications,
  page_shares,
  reading_channels,
  server_ops,
  server_records,
  sessions,
  space_members,
  users,
} from "@lumen/shared/schema/server";
import type { Db } from "./db";
import { forgetChannels } from "./channels";
import type { FileStore } from "./files";
import type { Hub } from "./live";

export interface DeletedAccount {
  workspaces: number;
  files: number;
}

export async function deleteAccount(db: Db, store: FileStore, hub: Hub | undefined, userId: string): Promise<DeletedAccount> {
  const owned = db
    .select({ id: space_members.space_id, role: space_members.role })
    .from(space_members)
    .where(eq(space_members.user_id, userId))
    .all()
    .filter((m) => m.role === "owner")
    .map((m) => m.id);

  // Who else could see those workspaces, to tell their devices access changed.
  const others = new Set<string>();
  if (owned.length) {
    for (const m of db.select({ id: space_members.user_id }).from(space_members).where(inArray(space_members.space_id, owned)).all()) others.add(m.id);
    for (const g of db.select({ id: page_shares.user_id }).from(page_shares).where(inArray(page_shares.space_id, owned)).all()) others.add(g.id);
  }
  others.delete(userId);

  const gone = owned.length ? db.select({ id: files.id }).from(files).where(inArray(files.space_id, owned)).all() : [];

  db.transaction((tx) => {
    if (owned.length) {
      tx.delete(server_ops).where(inArray(server_ops.space_id, owned)).run();
      tx.delete(server_records).where(inArray(server_records.space_id, owned)).run();
      tx.delete(space_members).where(inArray(space_members.space_id, owned)).run();
      tx.delete(page_shares).where(inArray(page_shares.space_id, owned)).run();
      tx.delete(invites).where(inArray(invites.space_id, owned)).run();
      tx.delete(notifications).where(inArray(notifications.space_id, owned)).run();
      tx.delete(files).where(inArray(files.space_id, owned)).run();
      // Channels on books in those workspaces have nothing left to read.
      const books = tx.select({ id: reading_channels.id }).from(reading_channels).where(inArray(reading_channels.space_id, owned)).all().map((r) => r.id);
      if (books.length) {
        tx.delete(channel_members).where(inArray(channel_members.channel_id, books)).run();
        tx.delete(reading_channels).where(inArray(reading_channels.id, books)).run();
      }
    }
    forgetChannels(tx as unknown as Db, userId);
    tx.delete(space_members).where(eq(space_members.user_id, userId)).run();
    tx.delete(page_shares).where(eq(page_shares.user_id, userId)).run();
    tx.delete(invites).where(eq(invites.invited_by, userId)).run();
    tx.delete(notifications).where(or(eq(notifications.user_id, userId), eq(notifications.actor_id, userId))).run();
    tx.delete(friendships).where(or(eq(friendships.requester_id, userId), eq(friendships.addressee_id, userId))).run();
    tx.delete(dictionary_words).where(eq(dictionary_words.user_id, userId)).run();
    tx.delete(sessions).where(eq(sessions.user_id, userId)).run();
    tx.delete(users).where(eq(users.id, userId)).run();
  });

  // The bytes go after the rows: a failed delete in storage leaves an orphan nobody can reach.
  await Promise.all(gone.map((f) => store.delete(f.id).catch(() => {})));

  if (others.size) {
    hub?.notify(others, { type: "access" });
    hub?.notify(others, { type: "inbox" });
  }
  // Its own devices find their session gone on their next request and sign out.
  hub?.notify([userId], { type: "access" });
  hub?.disconnect(userId);
  return { workspaces: owned.length, files: gone.length };
}
