/* =====================================================================
 * relay-backend.js — MODE ONLINE TANPA SETUP (server perantara MQTT publik)
 * Data room disimpan sebagai "retained message" di broker MQTT publik
 * gratis, jadi room tetap ada walau HP host pindah ke WhatsApp, layar
 * terkunci, atau beda kota/operator. Pemain cukup memasukkan kode room.
 * Struktur topik (mirip Firebase):
 *   kdmp-mdmp/v1/{KODE}/meta        -> JSON meta (retained)
 *   kdmp-mdmp/v1/{KODE}/p/{pid}     -> JSON pemain (retained, kosong = hapus)
 *   kdmp-mdmp/v1/{KODE}/on/{pid}    -> "1"/"0" kehadiran (retained, Last Will "0")
 *   kdmp-mdmp/v1/{KODE}/state       -> JSON state permainan (retained)
 *   kdmp-mdmp/v1/{KODE}/chat|react  -> pesan obrolan & reaksi
 * Antarmukanya sama dengan backend Firebase & Lokal.
 * ===================================================================== */

const MQTT_ESM = 'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.esm.js';
const MQTT_UMD = 'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.min.js';
const DEFAULT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const ROOT = 'kdmp-mdmp/v1';
const CONNECT_TIMEOUT = 7000;
const RETAINED_WAIT = 1800;

function brokers() {
  try {
    const custom = JSON.parse(localStorage.getItem('kdmp_mqtt_brokers') || 'null');
    if (Array.isArray(custom) && custom.length) return custom;
  } catch { /* abaikan */ }
  return DEFAULT_BROKERS;
}

async function loadMqtt() {
  if (window.mqtt?.connect) return window.mqtt;
  try {
    const mod = await import(MQTT_ESM);
    const m = mod.default?.connect ? mod.default : mod;
    if (m.connect) return m;
  } catch (err) { console.warn('[KDMP] ESM mqtt gagal, coba UMD', err); }
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = MQTT_UMD; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat pustaka MQTT'));
    document.head.appendChild(s);
  });
  if (!window.mqtt?.connect) throw new Error('Pustaka MQTT tidak tersedia');
  return window.mqtt;
}

function netStatus(type, text) {
  window.dispatchEvent(new CustomEvent('kdmp-net-status', { detail: { type, text } }));
}
const rand = () => Math.random().toString(36).slice(2, 10);
const td = new TextDecoder();

export async function createRelayBackend() {
  const mqtt = await loadMqtt();
  const conns = {};     // url -> { client, ready: Promise }
  const rooms = {};     // code -> cache
  const roomBroker = {};
  let seq = 0;

  function connect(url, opts = {}) {
    return new Promise((resolve, reject) => {
      const client = mqtt.connect(url, {
        clientId: 'kdmp_' + rand(), clean: true, keepalive: 25,
        reconnectPeriod: 2500, connectTimeout: CONNECT_TIMEOUT, protocolVersion: 4, ...opts,
      });
      let settled = false;
      const timer = setTimeout(() => { if (!settled) { settled = true; client.end(true); reject(new Error('Waktu habis: ' + url)); } }, CONNECT_TIMEOUT + 500);
      client.once('connect', () => { if (!settled) { settled = true; clearTimeout(timer); resolve(client); } });
      client.on('error', (e) => { if (!settled) { settled = true; clearTimeout(timer); client.end(true); reject(e); } });
    });
  }

  /** Koneksi bersama ke satu broker (dipakai baca/tulis semua room di broker itu). */
  function shared(url) {
    if (conns[url]) return conns[url].ready;
    const entry = { client: null };
    entry.ready = connect(url).then((client) => {
      entry.client = client;
      let lostTimer = null; let warned = false;
      client.on('offline', () => {
        clearTimeout(lostTimer);
        lostTimer = setTimeout(() => { warned = true; netStatus('warn', 'Koneksi internet terputus, mencoba menyambung ulang…'); }, 4000);
      });
      client.on('connect', () => {
        clearTimeout(lostTimer);
        if (warned) { warned = false; netStatus('ok', 'Tersambung kembali'); }
      });
      client.on('message', (topic, payload, packet) => onMessage(url, topic, payload, packet));
      return client;
    }).catch((err) => { delete conns[url]; throw err; });
    conns[url] = entry;
    return entry.ready;
  }

  async function firstBroker() {
    let lastErr;
    for (const url of brokers()) {
      try { await shared(url); return url; } catch (err) { lastErr = err; console.warn('[KDMP] broker gagal', url, err?.message); }
    }
    throw new Error('Tidak bisa terhubung ke server online. Periksa koneksi internet. (' + (lastErr?.message || '') + ')');
  }

  /* ---------- Cache room & pendengar ---------- */
  function cache(code) {
    return rooms[code] ||= {
      meta: null, players: {}, online: {}, state: null, gotMeta: false,
      ls: { meta: new Set(), players: new Set(), state: new Set(), chat: new Set(), react: new Set() },
      subscribed: null, metaWaiters: [],
    };
  }
  const fire = (r, kind, val) => r.ls[kind].forEach((fn) => { try { fn(val); } catch (e) { console.error(e); } });
  const playersView = (r) => {
    const out = {};
    for (const [id, p] of Object.entries(r.players)) {
      if (!p || typeof p.name !== 'string') continue;
      out[id] = r.online[id] === '0' ? { ...p, online: false } : (r.online[id] === '1' ? { ...p, online: true } : p);
    }
    return out;
  };

  function onMessage(url, topic, payload) {
    if (!topic.startsWith(ROOT + '/')) return;
    const [code, kind, id] = topic.slice(ROOT.length + 1).split('/');
    const r = rooms[code];
    if (!r || roomBroker[code] !== url) return;
    const text = td.decode(payload);
    if (kind === 'meta') {
      r.meta = text ? safeParse(text) : null; r.gotMeta = true;
      r.metaWaiters.splice(0).forEach((fn) => fn());
      fire(r, 'meta', r.meta);
    } else if (kind === 'p' && id) {
      if (text) r.players[id] = safeParse(text); else delete r.players[id];
      fire(r, 'players', playersView(r));
    } else if (kind === 'on' && id) {
      if (text) r.online[id] = text; else delete r.online[id];
      fire(r, 'players', playersView(r));
    } else if (kind === 'state') {
      r.state = text || null;
      fire(r, 'state', r.state ? safeParse(r.state) : null);
    } else if (kind === 'chat' || kind === 'react') {
      const msg = safeParse(text);
      if (msg) fire(r, kind, { ...msg, id: msg.id || `${msg.ts || Date.now()}_${++seq}` });
    }
  }

  /** Langganan semua topik room di broker tertentu, lalu tunggu data tersimpan (retained). */
  async function attach(code, url) {
    const r = cache(code);
    if (r.subscribed && roomBroker[code] === url) return r.subscribed;
    roomBroker[code] = url;
    r.meta = null; r.players = {}; r.online = {}; r.state = null; r.gotMeta = false;
    r.subscribed = (async () => {
      const client = await shared(url);
      const gotMeta = new Promise((res) => r.metaWaiters.push(res));
      await new Promise((res, rej) => client.subscribe(`${ROOT}/${code}/#`, { qos: 1 }, (err) => (err ? rej(err) : res())));
      await Promise.race([gotMeta, new Promise((res) => setTimeout(res, RETAINED_WAIT))]);
      return r;
    })();
    r.subscribed.catch(() => { r.subscribed = null; });
    return r.subscribed;
  }

  /** Cari broker yang menyimpan room ini. */
  async function locate(code) {
    if (rooms[code]?.subscribed && roomBroker[code]) {
      const r = await rooms[code].subscribed;
      if (r.meta) return r;
    }
    const hint = sessionStorage.getItem('kdmp_broker_' + code);
    const list = [...new Set([hint, ...brokers()].filter(Boolean))];
    for (const url of list) {
      try {
        const r = await attach(code, url);
        if (r.meta) { sessionStorage.setItem('kdmp_broker_' + code, url); return r; }
        const c = conns[url]?.client;
        if (c) c.unsubscribe(`${ROOT}/${code}/#`);
        rooms[code].subscribed = null;
      } catch (err) { console.warn('[KDMP] cek room di', url, 'gagal', err?.message); }
    }
    delete roomBroker[code];
    return null;
  }

  async function pub(code, sub, value, retain = true) {
    const url = roomBroker[code];
    if (!url) throw new Error('Room belum tersambung');
    const client = await shared(url);
    const payload = value == null ? '' : (typeof value === 'string' ? value : JSON.stringify(value));
    await new Promise((res, rej) => client.publish(`${ROOT}/${code}/${sub}`, payload, { qos: 1, retain }, (err) => (err ? rej(err) : res())));
  }

  const listen = (code, kind, cb, initial) => {
    const r = cache(code);
    r.ls[kind].add(cb);
    if (initial) queueMicrotask(() => { if (r.ls[kind].has(cb)) cb(initial(r)); });
    return () => r.ls[kind].delete(cb);
  };

  const presence = {}; // `${code}|${pid}` -> client

  return {
    mode: 'relay',

    async getMeta(code) { return (await locate(code))?.meta || null; },
    async getPlayers(code) { const r = await locate(code); return r ? playersView(r) : {}; },
    async createRoom(code, meta) {
      const url = await firstBroker();
      const r = await attach(code, url);
      const fresh = r.meta && r.meta.status !== 'closed' && Date.now() - (r.meta.createdAt || 0) < 24 * 3600 * 1000;
      if (fresh) throw new Error('Kode room sedang dipakai');
      // bersihkan sisa data lama dengan kode yang sama
      for (const pid of new Set([...Object.keys(r.players), ...Object.keys(r.online)])) {
        await pub(code, `p/${pid}`, null); await pub(code, `on/${pid}`, null);
      }
      if (r.state) await pub(code, 'state', null);
      r.players = {}; r.online = {}; r.state = null;
      sessionStorage.setItem('kdmp_broker_' + code, url);
      r.meta = meta;
      await pub(code, 'meta', meta);
    },
    async updateMeta(code, patch) {
      const r = cache(code);
      r.meta = { ...(r.meta || {}), ...patch };
      await pub(code, 'meta', r.meta);
    },
    async putPlayer(code, pid, data) {
      cache(code).players[pid] = data;
      await pub(code, `p/${pid}`, data);
    },
    async updatePlayer(code, pid, patch) {
      const r = cache(code);
      if (!r.players[pid]) return;
      if ('online' in patch) { r.online[pid] = patch.online ? '1' : '0'; await pub(code, `on/${pid}`, r.online[pid]); }
      const rest = { ...patch }; delete rest.online;
      if (Object.keys(rest).length) { r.players[pid] = { ...r.players[pid], ...rest }; await pub(code, `p/${pid}`, r.players[pid]); }
    },
    async removePlayer(code, pid) {
      const key = `${code}|${pid}`;
      if (presence[key]) { presence[key].end(true); delete presence[key]; }
      delete cache(code).players[pid];
      await pub(code, `p/${pid}`, null);
      await pub(code, `on/${pid}`, null);
    },
    async setState(code, state) {
      const raw = state ? JSON.stringify(state) : null;
      cache(code).state = raw;
      await pub(code, 'state', raw);
    },

    onMeta(code, cb) { return listen(code, 'meta', cb, (r) => r.meta); },
    onPlayers(code, cb) { return listen(code, 'players', cb, playersView); },
    onState(code, cb) { return listen(code, 'state', cb, (r) => (r.state ? safeParse(r.state) : null)); },

    async sendChat(code, msg) { await pub(code, 'chat', { ...msg, id: `${Date.now()}_${rand()}` }, false); },
    onChat(code, cb) { return listen(code, 'chat', cb); },
    async sendReaction(code, react) { await pub(code, 'react', { ...react, id: `${Date.now()}_${rand()}` }, false); },
    onReaction(code, cb) { return listen(code, 'react', cb); },

    /** Kehadiran: koneksi khusus dengan Last Will → otomatis "offline" saat HP tidur/putus. */
    setupPresence(code, pid) {
      const url = roomBroker[code];
      const key = `${code}|${pid}`;
      if (!url || presence[key]) return () => {};
      const topic = `${ROOT}/${code}/on/${pid}`;
      const client = mqtt.connect(url, {
        clientId: 'kdmp_on_' + rand(), clean: true, keepalive: 20, reconnectPeriod: 3000, connectTimeout: CONNECT_TIMEOUT,
        protocolVersion: 4, will: { topic, payload: '0', qos: 1, retain: true },
      });
      client.on('connect', () => client.publish(topic, '1', { qos: 1, retain: true }));
      client.on('error', (e) => console.warn('[KDMP presence]', e?.message));
      presence[key] = client;
      const off = () => { try { client.publish(topic, '0', { qos: 0, retain: true }); } catch { /* abaikan */ } };
      const onVis = () => { if (document.visibilityState === 'visible' && client.connected) client.publish(topic, '1', { qos: 1, retain: true }); };
      window.addEventListener('pagehide', off);
      document.addEventListener('visibilitychange', onVis);
      return () => {
        window.removeEventListener('pagehide', off);
        document.removeEventListener('visibilitychange', onVis);
        if (presence[key] === client) delete presence[key];
        client.end(true);
      };
    },
    async goOffline(code, pid) {
      await pub(code, `on/${pid}`, '0').catch(() => {});
    },
  };
}

function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
