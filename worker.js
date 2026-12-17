const SCHEMA =
  "CREATE TABLE IF NOT EXISTS items (" +
  "id TEXT PRIMARY KEY, " +
  "name TEXT NOT NULL, " +
  "qty TEXT NOT NULL DEFAULT '', " +
  "done INTEGER NOT NULL DEFAULT 0, " +
  "at INTEGER NOT NULL)";

let schemaReady = null;

function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = env.DB.prepare(SCHEMA)
      .run()
      .catch((err) => {
        schemaReady = null;
        throw err;
      });
  }
  return schemaReady;
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '';
}

function sameOriginWrite(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch (e) {
    return false;
  }
}

function readBody(request) {
  return request.json().catch(() => null);
}

async function listItems(env) {
  const res = await env.DB.prepare('SELECT id, name, qty, done, at FROM items ORDER BY at ASC').all();
  const rows = (res && res.results) || [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    qty: r.qty || '',
    done: !!r.done,
    at: typeof r.at === 'number' ? r.at : 0
  }));
}

async function handleApi(request, env) {
  await ensureSchema(env);

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method;

  if (method !== 'GET' && !sameOriginWrite(request)) {
    return json({ error: 'origin' }, 403);
  }

  if (path === '/api/items') {
    if (method === 'GET') {
      return json({ items: await listItems(env) });
    }

    if (method === 'POST') {
      const body = await readBody(request);
      if (!body) return json({ error: 'bad-request' }, 400);

      const name = cleanText(body.name, 60);
      const qty = cleanText(body.qty, 30);
      if (!name) return json({ error: 'name-required' }, 400);

      const dup = await env.DB.prepare('SELECT id FROM items WHERE lower(name) = lower(?) LIMIT 1')
        .bind(name)
        .first();
      if (dup) return json({ error: 'duplicate' }, 409);

      const id =
        typeof body.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(body.id)
          ? body.id
          : crypto.randomUUID();
      const existing = await env.DB.prepare('SELECT id FROM items WHERE id = ?').bind(id).first();
      if (existing) return json({ error: 'duplicate' }, 409);

      const at = typeof body.at === 'number' && isFinite(body.at) ? Math.floor(body.at) : Date.now();
      await env.DB.prepare('INSERT INTO items (id, name, qty, done, at) VALUES (?, ?, ?, 0, ?)')
        .bind(id, name, qty, at)
        .run();

      return json({ item: { id, name, qty, done: false, at } }, 201);
    }

    return json({ error: 'method' }, 405);
  }

  if (path === '/api/clear-done' && method === 'POST') {
    const body = await readBody(request);
    const ids = body && Array.isArray(body.ids)
      ? body.ids.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x))
      : [];

    let changes = 0;
    if (ids.length) {
      const marks = ids.map(() => '?').join(', ');
      const res = await env.DB.prepare('DELETE FROM items WHERE id IN (' + marks + ')')
        .bind(...ids)
        .run();
      changes = (res.meta && res.meta.changes) || 0;
    } else {
      const res = await env.DB.prepare('DELETE FROM items WHERE done = 1').run();
      changes = (res.meta && res.meta.changes) || 0;
    }
    return json({ removed: changes });
  }

  const m = path.match(/^\/api\/items\/([A-Za-z0-9_-]{1,64})$/);
  if (m) {
    const id = m[1];

    if (method === 'PATCH' || method === 'PUT') {
      const body = await readBody(request);
      if (!body) return json({ error: 'bad-request' }, 400);
      await env.DB.prepare('UPDATE items SET done = ? WHERE id = ?')
        .bind(body.done ? 1 : 0, id)
        .run();
      return json({ ok: true });
    }

    if (method === 'DELETE') {
      await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }

    return json({ error: 'method' }, 405);
  }

  return json({ error: 'not-found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      try {
        return await handleApi(request, env);
      } catch (err) {
        return json({ error: 'server' }, 500);
      }
    }

    return env.ASSETS.fetch(request);
  }
};
