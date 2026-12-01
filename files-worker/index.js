// lumen-files: PUT, GET and DELETE objects in the private lumen-files bucket, for the Lumen
// server only. Every request needs the shared token; people never talk to this Worker directly.

const same = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

export default {
  async fetch(request, env) {
    const auth = request.headers.get("authorization") ?? "";
    if (!env.FILES_TOKEN || !same(auth, `Bearer ${env.FILES_TOKEN}`)) return new Response("forbidden", { status: 403 });
    const key = decodeURIComponent(new URL(request.url).pathname.slice(1));
    if (!/^[\w-]{8,80}$/.test(key)) return new Response("bad key", { status: 400 });

    if (request.method === "PUT") {
      await env.FILES.put(key, request.body, { httpMetadata: { contentType: request.headers.get("content-type") ?? "application/octet-stream" } });
      return new Response("ok");
    }
    if (request.method === "GET") {
      const object = await env.FILES.get(key);
      if (!object) return new Response("not found", { status: 404 });
      return new Response(object.body, { headers: { "content-type": object.httpMetadata?.contentType ?? "application/octet-stream" } });
    }
    if (request.method === "DELETE") {
      await env.FILES.delete(key);
      return new Response("ok");
    }
    return new Response("method not allowed", { status: 405 });
  },
};
