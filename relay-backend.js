/* =====================================================================
 * relay-backend.js — MODE ONLINE TANPA SETUP (server perantara MQTT publik)
 * Data room DISALIN ke beberapa broker MQTT publik gratis sekaligus
 * (termasuk yang memakai port 443 agar tidak diblokir operator/Wi-Fi kantor).
 * Pemain cukup terhubung ke salah satu broker untuk menemukan room.
 * Setiap data diberi nomor versi (jam Lamport) sehingga data terbaru
 * selalu menang dan broker yang tertinggal otomatis disusulkan.
 *
 * Topik: kdmp-mdmp/v1/{KODE}/meta | p/{pid} | state  -> {"v":versi,"d":data} (retained)
 *        kdmp-mdmp/v1/{KODE}/on/{pid}                 -> "1"/"0" kehadiran (Last Will "0")
 *        kdmp-mdmp/v1/{KODE}/chat | react             -> pesan (tidak disimpan)
 * Antarmukanya sama dengan backend Firebase & Lokal.
 * ===================================================================== */

const MQTT_ESM = 'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.esm.js';
const MQTT_UMD = 'https://cdn.jsdelivr.net/npm/mqtt@5.17.0/dist/mqtt.min.js';
const DEFAULT_BROKERS = [
  { url: 'wss://broker.emqx.io:8084/mqtt' },
  { url: 'wss://mqtt.eclipseprojects.io:443/mqtt' },
  { url: 'wss://broker.hivemq.com:8884/mqtt' },
  { url: 'wss://demo.tbmq.io:443/mqtt', username: 'demo' },
];
const ROOT = 'kdmp-mdmp/v1';
const CONNECT_TIMEOUT = 8000;

function brokerConfigs() {
  try {
    const custom = JSON.parse(localStorage.getItem('kdmp_mqtt_brokers') || 'null');
    if (Array.isArray(custom) && custom.length) return custom.map((x) => (typeof x === 'string' ? { url: x } : x));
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

const netStatus = (type, text) => window.dispatchEvent(new CustomEvent('kdmp-net-status', { detail: { type, text } }));
const rand = () => Math.random().toString(36).slice(2, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const td = new TextDecoder();
const hostOf = (url) => { try { return new URL(url).hostname; } catch { return url; } };

export async function createRelayBackend() {
  const mqtt = await loadMqtt();
  const rooms = {};
  let downTimer = null; let warned = false;

  /* ---------------- Koneksi ke semua broker ---------------- */
  const brokers = brokerConfigs().map((cfg) => ({ cfg, url: cfg.url, client: null, up: false, settled: false, subs: new Set() }));
  const upCount = () => brokers.filter((b) => b.up).length;

  function refreshNet() {
    if (upCount() > 0) {
      clearTimeout(downTimer); downTimer = null;
      if (warned) { warned = false; netStatus('ok', 'Tersambung kembali ke server online'); }
    } else if (!downTimer && brokers.some((b) => b.everUp)) {
      downTimer = setTimeout(() => { downTimer = null; if (!upCount()) { warned = true; netStatus('warn', 'Koneksi internet terputus, mencoba menyambung ulang…'); } }, 4000);
    }
  }

  brokers.forEach((b) => {
    b.ready = new Promise((resolve) => {
      const client = mqtt.connect(b.url, {
        clientId: 'kdmp_' + rand(), clean: true, keepalive: 25, reconnectPeriod: 4000,
        connectTimeout: CONNECT_TIMEOUT, protocolVersion: 4, resubscribe: false,
        ...(b.cfg.username ? { username: b.cfg.username, password: b.cfg.password || '' } : {}),
      });
      b.client = client;
      const done = () => { if (!b.settled) { b.settled = true; resolve(); } };
      setTimeout(done, CONNECT_TIMEOUT + 500);
      client.on('connect', () => {
        b.up = true; b.everUp = true; b.subs.clear(); done();
        Object.values(rooms).forEach((r) => { if (r.attached) ensureSub(b, r.code); });
        refreshNet();
      });
      client.on('close', () => { if (b.up) { b.up = false; refreshNet(); } });
      client.on('offline', () => { b.up = false; refreshNet(); });
      client.on('error', (e) => { console.warn('[KDMP] broker', hostOf(b.url), e?.message); done(); });
      client.on('message', (topic, payload) => onMessage(b, topic, payload));
    });
  });

  /** Tunggu broker: semua selesai mencoba, atau ≥1 tersambung + jeda singkat. */
  async function waitBrokers() {
    const all = Promise.all(brokers.map((b) => b.ready));
    const someUp = (async () => {
      while (!upCount()) await sleep(150);
      await sleep(2500);
    })();
    await Promise.race([all, someUp, sleep(CONNECT_TIMEOUT + 1000)]);
  }

  /* ---------------- Cache room ---------------- */
  function cache(code) {
    return rooms[code] ||= {
      code, attached: false, clock: 0,
      meta: null, players: {}, state: null,
      ver: {}, envs: {}, brokerVer: {}, online: {}, seen: new Set(),
      ls: { meta: new Set(), players: new Set(), state: new Set(), chat: new Set(), react: new Set() },
      metaWaiters: [],
    };
  }
  const fire = (r, kind, val) => r.ls[kind].forEach((fn) => { try { fn(val); } catch (e) { console.error(e); } });
  function playersView(r) {
    const out = {};
    for (const [id, p] of Object.entries(r.players)) {
      if (!p || typeof p.name !== 'string') continue;
      const vals = Object.values(r.online[id] || {});
      if (vals.includes('1')) out[id] = { ...p, online: true };
      else if (vals.includes('0')) out[id] = { ...p, online: false };
      else out[id] = p;
    }
    return out;
  }
  const fireKey = (r, key) => {
    if (key === 'meta') fire(r, 'meta', r.meta);
    else if (key === 'state') fire(r, 'state', r.state ? safeParse(r.state) : null);
    else fire(r, 'players', playersView(r));
  };
  function applyKey(r, key, d) {
    if (key === 'meta') r.meta = d || null;
    else if (key === 'state') r.state = d || null;
    else { const pid = key.slice(2); if (d) r.players[pid] = d; else delete r.players[pid]; }
  }

  function parseEnv(kind, text) {
    if (!text) return { v: 0, d: null };
    const obj = safeParse(text);
    if (obj && typeof obj === 'object' && 'v' in obj && 'd' in obj) return { v: Number(obj.v) || 0, d: obj.d };
    return { v: 1, d: kind === 'state' ? text : obj }; // format lama
  }

  function onMessage(b, topic, payload) {
    if (!topic.startsWith(ROOT + '/')) return;
    const [code, kind, id] = topic.slice(ROOT.length + 1).split('/');
    const r = rooms[code];
    if (!r) return;
    const text = td.decode(payload);

    if (kind === 'on' && id) {
      r.online[id] ||= {};
      if (text) r.online[id][b.url] = text; else delete r.online[id][b.url];
      fire(r, 'players', playersView(r));
      return;
    }
    if (kind === 'chat' || kind === 'react') {
      const msg = safeParse(text);
      if (!msg) return;
      const mid = msg.id || `${msg.ts}_${msg.pid}_${msg.text || msg.emoji}`;
      if (r.seen.has(mid)) return;
      r.seen.add(mid);
      if (r.seen.size > 400) r.seen = new Set([...r.seen].slice(-200));
      fire(r, kind, { ...msg, id: mid });
      return;
    }
    let key;
    if (kind === 'meta' || kind === 'state') key = kind;
    else if (kind === 'p' && id) key = 'p/' + id;
    else return;

    const env = parseEnv(kind, text);
    (r.brokerVer[b.url] ||= {})[key] = env.v;
    r.clock = Math.max(r.clock, env.v);
    const cur = r.ver[key] ?? -1;
    if (env.v > cur) {
      r.ver[key] = env.v; r.envs[key] = env;
      applyKey(r, key, env.d);
      fireKey(r, key);
    } else if (env.v < cur && b.up) {
      sendEnv(b, code, key, r.envs[key]); // broker tertinggal → susulkan
    }
    if (key === 'meta' && r.meta) r.metaWaiters.splice(0).forEach((fn) => fn());
  }

  function sendEnv(b, code, key, env, cb) {
    if (!b.up || !env) { cb?.(new Error('offline')); return; }
    b.client.publish(`${ROOT}/${code}/${key}`, JSON.stringify(env), { qos: 1, retain: true }, (err) => cb?.(err));
  }

  function ensureSub(b, code) {
    if (!b.up || b.subs.has(code)) return;
    b.subs.add(code);
    b.client.subscribe(`${ROOT}/${code}/#`, { qos: 1 }, async (err) => {
      if (err) { b.subs.delete(code); return; }
      await sleep(2500);
      // susulkan data yang belum/kurang baru di broker ini
      const r = rooms[code];
      if (!r || !b.up) return;
      for (const [key, env] of Object.entries(r.envs)) {
        if ((r.brokerVer[b.url]?.[key] ?? -1) < env.v) sendEnv(b, code, key, env);
      }
    });
  }

  /** Langganan room di semua broker yang tersambung, tunggu data tersimpan. */
  async function attach(code, metaWait = 3500) {
    const r = cache(code);
    if (r.attached && r.meta) return r;
    r.attached = true;
    await waitBrokers();
    if (!upCount()) return r;
    const gotMeta = r.meta ? Promise.resolve() : new Promise((res) => r.metaWaiters.push(res));
    brokers.forEach((b) => ensureSub(b, code));
    const found = await Promise.race([gotMeta.then(() => true), sleep(metaWait).then(() => false)]);
    if (found) await sleep(700); // beri kesempatan broker lain mengirim versi yang lebih baru
    return r;
  }

  /** Tulis satu kunci ke semua broker yang tersambung (minimal 1 harus berhasil). */
  async function write(code, key, d) {
    const r = cache(code);
    const v = Math.max(Date.now(), r.clock + 1);
    r.clock = v;
    const env = { v, d: d ?? null };
    r.ver[key] = v; r.envs[key] = env;
    applyKey(r, key, env.d);
    fireKey(r, key);
    const live = brokers.filter((b) => b.up);
    if (!live.length) throw new Error('Tidak terhubung ke server online. Periksa internet.');
    await Promise.any(live.map((b) => new Promise((res, rej) => sendEnv(b, code, key, env, (err) => (err ? rej(err) : res())))))
      .catch(() => { throw new Error('Gagal mengirim data ke server online'); });
  }

  function publishRaw(code, sub, text, retain) {
    const live = brokers.filter((b) => b.up);
    if (!live.length) return Promise.reject(new Error('Tidak terhubung ke server online. Periksa internet.'));
    return Promise.any(live.map((b) => new Promise((res, rej) => b.client.publish(`${ROOT}/${code}/${sub}`, text, { qos: 1, retain }, (e) => (e ? rej(e) : res())))));
  }

  const listen = (code, kind, cb, initial) => {
    const r = cache(code);
    r.ls[kind].add(cb);
    if (initial) queueMicrotask(() => { if (r.ls[kind].has(cb)) cb(initial(r)); });
    return () => r.ls[kind].delete(cb);
  };

  const presence = {};

  return {
    mode: 'relay',

    /** Penjelasan saat room tidak ditemukan. */
    notFoundHint() {
      const n = upCount();
      if (!n) return 'Tidak bisa terhubung ke server online. Coba ganti jaringan (Wi-Fi ↔ data seluler) lalu muat ulang.';
      return `Room tidak ditemukan (terhubung ke ${n}/${brokers.length} server). Cek kodenya, atau minta host membuat room baru.`;
    },

    async getMeta(code) { const r = await attach(code); return r.meta || null; },
    async getPlayers(code) { const r = await attach(code); return playersView(r); },
    async createRoom(code, meta) {
      const r = await attach(code, 1200);
      if (!upCount()) throw new Error('Tidak bisa terhubung ke server online. Coba ganti jaringan lalu muat ulang.');
      const fresh = r.meta && r.meta.status !== 'closed' && Date.now() - (r.meta.createdAt || 0) < 24 * 3600 * 1000;
      if (fresh) throw new Error('Kode room sedang dipakai');
      for (const pid of Object.keys(r.players)) await write(code, 'p/' + pid, null);
      for (const pid of Object.keys(r.online)) await publishRaw(code, `on/${pid}`, '', true).catch(() => {});
      r.online = {};
      if (r.state) await write(code, 'state', null);
      await write(code, 'meta', meta);
    },
    async updateMeta(code, patch) { await write(code, 'meta', { ...(cache(code).meta || {}), ...patch }); },
    async putPlayer(code, pid, data) { await write(code, 'p/' + pid, data); },
    async updatePlayer(code, pid, patch) {
      const r = cache(code);
      if (!r.players[pid]) return;
      if ('online' in patch) {
        const val = patch.online ? '1' : '0';
        r.online[pid] = Object.fromEntries(brokers.filter((b) => b.up).map((b) => [b.url, val]));
        fire(r, 'players', playersView(r));
        await publishRaw(code, `on/${pid}`, val, true).catch(() => {});
      }
      const rest = { ...patch }; delete rest.online;
      if (Object.keys(rest).length) await write(code, 'p/' + pid, { ...r.players[pid], ...rest });
    },
    async removePlayer(code, pid) {
      const key = `${code}|${pid}`;
      if (presence[key]) { presence[key].forEach((c) => c.end(true)); delete presence[key]; }
      await write(code, 'p/' + pid, null);
      await publishRaw(code, `on/${pid}`, '', true).catch(() => {});
    },
    async setState(code, state) { await write(code, 'state', state ? JSON.stringify(state) : null); },

    onMeta(code, cb) { return listen(code, 'meta', cb, (r) => r.meta); },
    onPlayers(code, cb) { return listen(code, 'players', cb, playersView); },
    onState(code, cb) { return listen(code, 'state', cb, (r) => (r.state ? safeParse(r.state) : null)); },

    async sendChat(code, msg) { await publishRaw(code, 'chat', JSON.stringify({ ...msg, id: `${Date.now()}_${rand()}` }), false); },
    onChat(code, cb) { return listen(code, 'chat', cb); },
    async sendReaction(code, react) { await publishRaw(code, 'react', JSON.stringify({ ...react, id: `${Date.now()}_${rand()}` }), false); },
    onReaction(code, cb) { return listen(code, 'react', cb); },

    /** Kehadiran di tiap broker dengan Last Will "0" → otomatis offline saat HP tidur/putus. */
    setupPresence(code, pid) {
      const key = `${code}|${pid}`;
      if (presence[key]) return () => {};
      const topic = `${ROOT}/${code}/on/${pid}`;
      const clients = brokers.filter((b) => b.everUp).map((b) => {
        const c = mqtt.connect(b.url, {
          clientId: 'kdmp_on_' + rand(), clean: true, keepalive: 20, reconnectPeriod: 4000, connectTimeout: CONNECT_TIMEOUT,
          protocolVersion: 4, will: { topic, payload: '0', qos: 1, retain: true },
          ...(b.cfg.username ? { username: b.cfg.username, password: b.cfg.password || '' } : {}),
        });
        c.on('connect', () => c.publish(topic, '1', { qos: 1, retain: true }));
        c.on('error', () => {});
        return c;
      });
      presence[key] = clients;
      const off = () => clients.forEach((c) => { try { c.publish(topic, '0', { qos: 0, retain: true }); } catch { /* abaikan */ } });
      const onVis = () => { if (document.visibilityState === 'visible') clients.forEach((c) => c.connected && c.publish(topic, '1', { qos: 1, retain: true })); };
      window.addEventListener('pagehide', off);
      document.addEventListener('visibilitychange', onVis);
      return () => {
        window.removeEventListener('pagehide', off);
        document.removeEventListener('visibilitychange', onVis);
        if (presence[key] === clients) delete presence[key];
        clients.forEach((c) => c.end(true));
      };
    },
    async goOffline(code, pid) { await publishRaw(code, `on/${pid}`, '0', true).catch(() => {}); },
  };
}

function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
