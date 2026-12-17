(() => {
  'use strict';

  const STORAGE_KEY = 'saaman-list-v1';
  const OUTBOX_KEY = 'saaman-list-outbox-v1';
  const MIGRATED_KEY = 'saaman-list-synced-v2';
  const POLL_MS = 3000;

  const state = { items: [], online: true };
  let serverItems = [];
  let outbox = [];
  let flushing = false;
  let pollTimer = 0;

  const $ = (sel) => document.querySelector(sel);
  const addForm = $('#addForm');
  const nameInput = $('#nameInput');
  const qtyInput = $('#qtyInput');
  const listEl = $('#list');
  const emptyEl = $('#empty');
  const listTitle = $('#listTitle');
  const clearBtn = $('#clearBtn');
  const shareBtn = $('#shareBtn');
  const toastEl = $('#toast');
  const syncStatus = $('#syncStatus');

  /* ---------- helpers ---------- */

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    if (!name) return null;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : genId(),
      name,
      qty: typeof raw.qty === 'string' ? raw.qty.trim().slice(0, 30) : '',
      done: !!raw.done,
      at: typeof raw.at === 'number' && isFinite(raw.at) ? raw.at : Date.now()
    };
  }

  function genId() {
    if (window.crypto && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  /* ---------- local storage (cache + offline outbox) ---------- */

  function loadCache() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const data = raw ? JSON.parse(raw) : [];
      serverItems = Array.isArray(data) ? data.map(normalizeItem).filter(Boolean) : [];
    } catch (e) {
      serverItems = [];
    }
  }

  function saveCache() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(serverItems));
    } catch (e) {
      /* storage full or blocked: app still works for this session */
    }
  }

  function loadOutbox() {
    try {
      const raw = localStorage.getItem(OUTBOX_KEY);
      const data = raw ? JSON.parse(raw) : [];
      return Array.isArray(data) ? data.filter((op) => op && typeof op.op === 'string') : [];
    } catch (e) {
      return [];
    }
  }

  function saveOutbox() {
    try {
      if (outbox.length) localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox));
      else localStorage.removeItem(OUTBOX_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  /* ---------- offline ops ---------- */

  function applyOps(base, ops) {
    let items = base.map((x) => ({ ...x }));
    for (const op of ops) {
      if (op.op === 'add') {
        const it = normalizeItem(op.item);
        if (!it) continue;
        const exists = items.some(
          (x) => x.id === it.id || x.name.toLowerCase() === it.name.toLowerCase()
        );
        if (!exists) items.push(it);
      } else if (op.op === 'done') {
        const it = items.find((x) => x.id === op.id);
        if (it) it.done = !!op.done;
      } else if (op.op === 'delete') {
        items = items.filter((x) => x.id !== op.id);
      } else if (op.op === 'clearDone') {
        const ids = new Set(Array.isArray(op.ids) ? op.ids : []);
        items = items.filter((x) => !ids.has(x.id));
      }
    }
    return items;
  }

  function recompute() {
    state.items = applyOps(serverItems, outbox);
    saveCache();
    render();
  }

  /* ---------- server API ---------- */

  async function api(path, options) {
    const opts = Object.assign({ cache: 'no-store' }, options || {});
    if (opts.body && typeof opts.body !== 'string') {
      opts.headers = Object.assign({ 'content-type': 'application/json' }, opts.headers || {});
      opts.body = JSON.stringify(opts.body);
    }
    return fetch(path, opts);
  }

  function setOnline(online) {
    state.online = online;
    updateStatus();
  }

  function updateStatus() {
    if (!syncStatus) return;
    syncStatus.textContent = state.online
      ? 'Sab phones par live sync · Offline bhi chalti hai'
      : 'Offline — internet aane par apne aap sync hoga';
  }

  async function refresh() {
    try {
      const res = await api('/api/items');
      if (!res.ok) throw new Error('http ' + res.status);
      const data = await res.json();
      const incoming = Array.isArray(data.items)
        ? data.items.map(normalizeItem).filter(Boolean)
        : [];
      const changed = JSON.stringify(incoming) !== JSON.stringify(serverItems);
      serverItems = incoming;
      setOnline(true);
      if (changed) {
        recompute();
      } else {
        saveCache();
        if (outbox.length) recompute();
      }
    } catch (e) {
      setOnline(false);
    }
  }

  async function sendOp(op) {
    let res;
    if (op.op === 'add') {
      res = await api('/api/items', { method: 'POST', body: op.item });
      if (res.ok || res.status === 409) return 'ok';
      if (res.status >= 500) return 'retry';
      return 'drop';
    }
    if (op.op === 'done') {
      res = await api('/api/items/' + encodeURIComponent(op.id), {
        method: 'PATCH',
        body: { done: !!op.done }
      });
      if (res.ok || res.status === 404) return 'ok';
      if (res.status >= 500) return 'retry';
      return 'drop';
    }
    if (op.op === 'delete') {
      res = await api('/api/items/' + encodeURIComponent(op.id), { method: 'DELETE' });
      if (res.ok || res.status === 404) return 'ok';
      if (res.status >= 500) return 'retry';
      return 'drop';
    }
    if (op.op === 'clearDone') {
      res = await api('/api/clear-done', { method: 'POST', body: { ids: op.ids || [] } });
      if (res.ok) return 'ok';
      if (res.status >= 500) return 'retry';
      return 'drop';
    }
    return 'drop';
  }

  async function flush() {
    if (flushing || !outbox.length) return;
    flushing = true;
    let needRefresh = false;
    try {
      while (outbox.length) {
        const op = outbox[0];
        let result;
        try {
          result = await sendOp(op);
        } catch (e) {
          setOnline(false);
          break;
        }
        if (result === 'retry') break;
        outbox.shift();
        saveOutbox();
        needRefresh = true;
      }
    } finally {
      flushing = false;
    }
    if (needRefresh) {
      if (!outbox.length) await refresh();
      else recompute();
    }
  }

  function enqueue(op) {
    outbox.push(op);
    saveOutbox();
    recompute();
    flush();
  }

  function migrateLegacy() {
    try {
      if (localStorage.getItem(MIGRATED_KEY)) return;
      localStorage.setItem(MIGRATED_KEY, '1');
      const pending = serverItems.filter((x) => !x.done);
      if (!pending.length) return;
      for (const it of pending) {
        outbox.push({
          op: 'add',
          item: { id: it.id, name: it.name, qty: it.qty, done: false, at: it.at || Date.now() }
        });
      }
      saveOutbox();
    } catch (e) {
      /* ignore */
    }
  }

  /* ---------- share link decoding (old snapshot links) ---------- */

  function decodePayload(str) {
    try {
      const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const data = JSON.parse(new TextDecoder().decode(bytes));
      if (!Array.isArray(data)) return [];
      return data
        .filter(Array.isArray)
        .map((row) => ({
          name: typeof row[0] === 'string' ? row[0].trim().slice(0, 60) : '',
          qty: typeof row[1] === 'string' ? row[1].trim().slice(0, 30) : '',
          done: !!row[2]
        }))
        .filter((x) => x.name);
    } catch (e) {
      return [];
    }
  }

  function importFromHash() {
    const hash = location.hash || '';
    if (!hash.startsWith('#list=')) return;

    const incoming = decodePayload(hash.slice('#list='.length));

    // Remove the payload from the address bar after reading it.
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) {
      /* ignore */
    }

    if (incoming.length === 0) return;

    let added = 0;
    for (const inc of incoming) {
      const exists = state.items.some((it) => it.name.toLowerCase() === inc.name.toLowerCase());
      if (!exists) {
        outbox.push({
          op: 'add',
          item: { id: genId(), name: inc.name, qty: inc.qty, done: false, at: Date.now() }
        });
        added++;
      }
    }
    saveOutbox();
    recompute();
    flush();

    if (added > 0) toast(added + ' item list mein add hue');
    else toast('Ye item pehle se list mein hain');
  }

  /* ---------- actions ---------- */

  function addItem(rawName, rawQty) {
    const name = rawName.trim().replace(/\s+/g, ' ').slice(0, 60);
    const qty = rawQty.trim().replace(/\s+/g, ' ').slice(0, 30);
    if (!name) return false;

    const exists = state.items.some((it) => it.name.toLowerCase() === name.toLowerCase());
    if (exists) {
      toast('"' + name + '" pehle se list mein hai');
      return false;
    }

    enqueue({ op: 'add', item: { id: genId(), name, qty, done: false, at: Date.now() } });
    return true;
  }

  function toggleItem(id) {
    const it = state.items.find((x) => x.id === id);
    if (!it) return;
    enqueue({ op: 'done', id, done: !it.done });
  }

  function deleteItem(id) {
    enqueue({ op: 'delete', id });
  }

  function clearDone() {
    const ids = state.items.filter((x) => x.done).map((x) => x.id);
    if (!ids.length) return;
    enqueue({ op: 'clearDone', ids });
    toast(ids.length + ' kharida hua item hata diya');
  }

  /* ---------- share ---------- */

  async function shareList() {
    const url = location.origin + location.pathname;

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Saaman List', text: 'Hamari ghar ki grocery list', url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        // Share failed: fall back to copying the link.
      }
    }

    const copied = await copyText(url);
    if (copied) {
      toast('Link copy ho gaya. Family ko bhej do.');
    } else {
      window.prompt('Ye link copy karo:', url);
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) {
      /* try fallback below */
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------- rendering ---------- */

  function renderItem(it) {
    const li = document.createElement('li');
    li.className = 'item' + (it.done ? ' done' : '');
    li.dataset.id = it.id;

    const check = document.createElement('button');
    check.type = 'button';
    check.className = 'check';
    check.dataset.action = 'toggle';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', it.done ? 'true' : 'false');
    check.setAttribute('aria-label', (it.done ? 'Wapas baaki mein daalo: ' : 'Kharid liya: ') + it.name);
    check.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    const text = document.createElement('div');
    text.className = 'item-text';
    text.dataset.action = 'toggle';

    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = it.name;

    text.appendChild(name);
    if (it.qty) {
      const qty = document.createElement('span');
      qty.className = 'item-qty';
      qty.textContent = it.qty;
      text.appendChild(qty);
    }

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.dataset.action = 'delete';
    del.setAttribute('aria-label', 'Hatao: ' + it.name);
    del.textContent = '\u00d7';

    li.append(check, text, del);
    return li;
  }

  function render() {
    const pending = state.items.filter((x) => !x.done);
    const done = state.items.filter((x) => x.done);
    const ordered = pending.concat(done);

    listEl.textContent = '';
    const frag = document.createDocumentFragment();
    for (const it of ordered) frag.appendChild(renderItem(it));
    listEl.appendChild(frag);

    const total = state.items.length;
    emptyEl.hidden = total > 0;
    listEl.hidden = total === 0;
    clearBtn.hidden = done.length === 0;

    if (total === 0) {
      listTitle.textContent = 'List';
    } else if (pending.length > 0) {
      listTitle.textContent = 'List · ' + pending.length + ' baaki';
    } else {
      listTitle.textContent = 'List · sab kharid liya';
    }
  }

  /* ---------- toast ---------- */

  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  /* ---------- sync loop ---------- */

  function tick() {
    if (document.hidden) return;
    if (outbox.length) flush();
    else refresh();
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(tick, POLL_MS);
  }

  /* ---------- events ---------- */

  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!nameInput.value.trim()) {
      nameInput.focus();
      return;
    }
    if (addItem(nameInput.value, qtyInput.value)) {
      nameInput.value = '';
      qtyInput.value = '';
      nameInput.focus();
    }
  });

  listEl.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const li = target.closest('.item');
    if (!li) return;
    const id = li.dataset.id;
    if (target.dataset.action === 'toggle') toggleItem(id);
    else if (target.dataset.action === 'delete') deleteItem(id);
  });

  clearBtn.addEventListener('click', clearDone);
  shareBtn.addEventListener('click', shareList);
  window.addEventListener('hashchange', importFromHash);
  window.addEventListener('online', () => {
    setOnline(true);
    tick();
  });
  window.addEventListener('offline', () => setOnline(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) tick();
  });

  /* ---------- boot ---------- */

  loadCache();
  outbox = loadOutbox();
  migrateLegacy();
  recompute();
  updateStatus();
  importFromHash();
  tick();
  startPolling();

  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
})();
