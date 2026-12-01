// Files: the bytes of opened PDFs and Word documents, images and research files. The device
// makes the id (so a block can point at a file before it's uploaded), uploads once, and anyone
// who can read the block the file belongs to can download it. Bytes live in Cloudflare R2
// through a small Worker (files-worker/), or on local disk when that isn't configured (tests,
// running the server locally).

import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Hono, Context } from "hono";
import { eq } from "drizzle-orm";
import { canEdit } from "@lumen/shared";
import { files, type UserRow } from "@lumen/shared/schema/server";
import { createRegistry, loadGrants } from "./access";
import type { Db } from "./db";

/** Largest file accepted, in bytes. */
export const MAX_FILE = 50 * 1024 * 1024;

export interface FileStore {
  put(key: string, data: Uint8Array, type: string): Promise<void>;
  get(key: string): Promise<Uint8Array | undefined>;
  delete(key: string): Promise<void>;
}

/** Files on a local folder (tests, local runs). */
export function diskStore(dir: string): FileStore {
  const path = (key: string) => join(dir, key.replace(/[^\w-]/g, "_"));
  return {
    async put(key, data) {
      await mkdir(dir, { recursive: true });
      await writeFile(path(key), data);
    },
    async get(key) {
      try {
        return new Uint8Array(await readFile(path(key)));
      } catch {
        return undefined;
      }
    },
    async delete(key) {
      await unlink(path(key)).catch(() => {});
    },
  };
}

/** Files in R2, through the lumen-files Worker (which only answers with the shared token). */
export function workerStore(url: string, token: string): FileStore {
  const at = (key: string) => `${url.replace(/\/+$/, "")}/${encodeURIComponent(key)}`;
  const auth = { authorization: `Bearer ${token}` };
  return {
    async put(key, data, type) {
      const res = await fetch(at(key), { method: "PUT", body: data, headers: { ...auth, "content-type": type } });
      if (!res.ok) throw new Error(`File storage said ${res.status}`);
    },
    async get(key) {
      const res = await fetch(at(key), { headers: auth });
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`File storage said ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async delete(key) {
      await fetch(at(key), { method: "DELETE", headers: auth });
    },
  };
}

/** The store from the environment: R2 when LUMEN_FILES_URL and LUMEN_FILES_TOKEN are set, else disk. */
export function storeFromEnv(): FileStore {
  const url = process.env.LUMEN_FILES_URL;
  const token = process.env.LUMEN_FILES_TOKEN;
  if (url && token) return workerStore(url, token);
  return diskStore(process.env.LUMEN_FILES_DIR ?? join(process.env.LUMEN_DB ? join(process.env.LUMEN_DB, "..") : ".", "files"));
}

type Env = { Variables: { user: UserRow; token: string } };

const ID = /^[0-9a-f-]{16,64}$/i;

export function mountFiles(app: Hono<Env>, db: Db, store: FileStore) {
  /** Can this person read (or write) the block a file belongs to? */
  const allowed = (c: Context<Env>, spaceId: string, blockId: string, write: boolean) => {
    const grants = loadGrants(db, c.get("user").id);
    const spaceRole = grants.spaces.get(spaceId);
    if (write ? canEdit(spaceRole) : !!spaceRole) return true;
    const registry = createRegistry(db);
    const place = registry.get(blockId);
    if (!place || place.space_id !== spaceId) return false;
    return write ? registry.canWrite(grants, blockId) : registry.canRead(grants, blockId);
  };

  app.post("/files/:id", async (c) => {
    const id = c.req.param("id");
    const q = c.req.query();
    if (!ID.test(id) || !q.space_id || !q.block_id || !q.name) return c.json({ error: "invalid request" }, 400);
    const existing = db.select().from(files).where(eq(files.id, id)).get();
    // Already here (a retried upload): fine, as long as it's the same place.
    if (existing) return existing.space_id === q.space_id ? c.json({ ok: true }) : c.json({ error: "That file id is taken." }, 409);
    if (!allowed(c, q.space_id, q.block_id, true)) return c.json({ error: "You can only view this workspace." }, 403);
    const length = Number(c.req.header("content-length") ?? 0);
    if (length > MAX_FILE) return c.json({ error: "Files can be up to 50 MB." }, 413);
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (data.length > MAX_FILE) return c.json({ error: "Files can be up to 50 MB." }, 413);
    const type = (q.type || "application/octet-stream").slice(0, 120);
    await store.put(id, data, type);
    db.insert(files)
      .values({ id, space_id: q.space_id, block_id: q.block_id, owner_id: c.get("user").id, name: q.name.slice(0, 300), type, size: data.length, created_at: Date.now() })
      .onConflictDoNothing()
      .run();
    return c.json({ ok: true });
  });

  app.get("/files/:id", async (c) => {
    const row = db.select().from(files).where(eq(files.id, c.req.param("id"))).get();
    if (!row || !allowed(c, row.space_id, row.block_id, false)) return c.json({ error: "not found" }, 404);
    const data = await store.get(row.id);
    if (!data) return c.json({ error: "not found" }, 404);
    return c.body(data as unknown as ArrayBuffer, 200, {
      "content-type": row.type,
      "content-length": String(data.length),
      "cache-control": "private, max-age=31536000, immutable",
    });
  });
}

/** Files in memory (tests). */
export function memoryStore(): FileStore {
  const m = new Map<string, Uint8Array>();
  return {
    put: async (k, d) => void m.set(k, d),
    get: async (k) => m.get(k),
    delete: async (k) => void m.delete(k),
  };
}
