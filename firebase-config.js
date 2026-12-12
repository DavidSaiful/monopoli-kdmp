/* =====================================================================
 * firebase-config.js
 * Ada 3 cara mengaktifkan MODE ONLINE (urutan prioritas):
 * 1) Isi `firebaseConfig` di bawah (cara klasik, edit file).
 * 2) TANPA EDIT FILE: di halaman game klik "⚙️ Hubungkan Firebase", tempel
 *    konfigurasi dari Firebase Console. Disimpan di browser host.
 * 3) Tautan undangan dari host membawa konfigurasi (#fb=...), jadi pemain
 *    lain otomatis online tanpa mengatur apa pun.
 * Jika tidak ada konfigurasi, game berjalan dalam MODE LOKAL (demo).
 *
 * Kedua backend (Firebase & Lokal) memiliki antarmuka fungsi yang sama,
 * sehingga game.js tidak perlu tahu backend mana yang dipakai.
 * ===================================================================== */

export const firebaseConfig = {
  apiKey: '',
  authDomain: '',
  databaseURL: '',          // contoh: https://nama-project-default-rtdb.asia-southeast1.firebasedatabase.app
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
};

import { createRelayBackend } from './relay-backend.js?v=20261212c';

const FIREBASE_VERSION = '10.12.2';
const ROOT = 'rooms';
const STORE_KEY = 'kdmp_fb_config';
const CONFIG_FIELDS = ['apiKey', 'authDomain', 'databaseURL', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];

/* ---------- Konfigurasi runtime (tanpa edit file) ---------- */
function pickFields(obj) {
  const out = {};
  CONFIG_FIELDS.forEach((k) => { if (obj && typeof obj[k] === 'string' && obj[k].trim()) out[k] = obj[k].trim(); });
  return out;
}

/** Validasi minimum agar bisa terhubung ke Realtime Database. */
export function validateConfig(cfg) {
  if (!cfg || !cfg.apiKey) return 'apiKey tidak ditemukan.';
  if (!cfg.projectId) return 'projectId tidak ditemukan.';
  if (!cfg.databaseURL) return 'databaseURL tidak ditemukan. Pastikan Realtime Database sudah dibuat, lalu salin ulang konfigurasinya (atau tambahkan baris databaseURL secara manual).';
  if (!/^https:\/\/[a-z0-9.-]+\.(firebasedatabase\.app|firebaseio\.com)\/?$/i.test(cfg.databaseURL)) {
    return 'Format databaseURL tidak dikenali. Contoh: https://nama-project-default-rtdb.asia-southeast1.firebasedatabase.app';
  }
  return null;
}

/** Ubah teks tempelan (potongan kode JS atau JSON) menjadi objek konfigurasi. */
export function parseConfigText(text) {
  const src = String(text || '');
  const start = src.indexOf('{');
  const end = src.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Tidak menemukan blok { ... } konfigurasi.');
  const body = src.slice(start, end + 1);
  let obj = null;
  try {
    obj = JSON.parse(body);
  } catch {
    const out = {};
    const re = /["']?([A-Za-z]+)["']?\s*:\s*(["'`])(.*?)\2/g;
    let m;
    while ((m = re.exec(body))) out[m[1]] = m[3];
    obj = out;
  }
  const cfg = pickFields(obj);
  if (cfg.databaseURL) cfg.databaseURL = cfg.databaseURL.replace(/\/+$/, '');
  const err = validateConfig(cfg);
  if (err) throw new Error(err);
  return cfg;
}

export function encodeConfig(cfg) {
  const json = JSON.stringify(pickFields(cfg));
  return btoa(unescape(encodeURIComponent(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeConfig(str) {
  try {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/');
    const cfg = pickFields(JSON.parse(decodeURIComponent(escape(atob(b64)))));
    return validateConfig(cfg) ? null : cfg;
  } catch {
    return null;
  }
}

export function saveRuntimeConfig(cfg) { localStorage.setItem(STORE_KEY, JSON.stringify(pickFields(cfg))); }
export function clearRuntimeConfig() { localStorage.removeItem(STORE_KEY); }

/** Ambil konfigurasi dari tautan undangan (#fb=...) lalu simpan. */
function absorbConfigFromHash() {
  const m = location.hash.match(/fb=([A-Za-z0-9_-]+)/);
  if (!m) return;
  const cfg = decodeConfig(m[1]);
  if (cfg) saveRuntimeConfig(cfg);
  history.replaceState(null, '', location.pathname + location.search);
}

/** Sumber konfigurasi aktif: 'file' | 'browser' | null */
export function getConfigSource() {
  if (firebaseConfig.apiKey && firebaseConfig.databaseURL) return 'file';
  try {
    const cfg = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (cfg && !validateConfig(cfg)) return 'browser';
  } catch { /* abaikan */ }
  return null;
}

export function getActiveConfig() {
  const src = getConfigSource();
  if (src === 'file') return firebaseConfig;
  if (src === 'browser') return JSON.parse(localStorage.getItem(STORE_KEY));
  return null;
}

export function isFirebaseConfigured() {
  return getConfigSource() !== null;
}

/** Uji koneksi & izin baca sebelum konfigurasi disimpan. */
export async function testConnection(cfg) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const appMod = await import(`${base}/firebase-app.js`);
  const db = await import(`${base}/firebase-database.js`);
  const app = appMod.initializeApp(cfg, `kdmp-test-${Date.now()}`);
  try {
    const database = db.getDatabase(app);
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('Waktu habis. Periksa databaseURL & koneksi internet.')), 10000));
    await Promise.race([db.get(db.ref(database, `${ROOT}/__CEK__/meta`)), timeout]);
    return true;
  } catch (err) {
    const msg = String(err && err.message || err);
    if (/permission/i.test(msg)) throw new Error('Akses ditolak. Pastikan Rules database sudah diisi & di-Publish (lihat langkah 3).');
    throw new Error(msg);
  } finally {
    appMod.deleteApp(app).catch(() => {});
  }
}

/** Pilih backend: Firebase (jika diatur) → Online server perantara (tanpa setup) → Mode Lokal. */
export async function createBackend() {
  absorbConfigFromHash();
  if (isFirebaseConfigured()) {
    try {
      return await createFirebaseBackend(getActiveConfig());
    } catch (err) {
      console.error('[KDMP] Gagal memuat Firebase, coba server perantara:', err);
    }
  }
  if (!/[?&]lokal=1/.test(location.search)) {
    try {
      return await createRelayBackend();
    } catch (err) {
      console.error('[KDMP] Server perantara tidak tersedia, beralih ke Mode Lokal:', err);
    }
  }
  return createLocalBackend();
}

/* =====================================================================
 * BACKEND FIREBASE REALTIME DATABASE
 * Struktur data:
 * rooms/{KODE}/meta       -> { hostId, status: lobby|playing|closed, createdAt }
 * rooms/{KODE}/players/{id} -> { name, isBot, online, joinedAt }
 * rooms/{KODE}/state      -> string JSON state permainan (aman dari quirk array RTDB)
 * rooms/{KODE}/chat/{push}      -> { pid, name, color, text, ts }
 * rooms/{KODE}/reactions/{push} -> { pid, name, emoji, ts }
 * ===================================================================== */
async function createFirebaseBackend(config) {
  const base = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;
  const appMod = await import(`${base}/firebase-app.js`);
  const db = await import(`${base}/firebase-database.js`);

  const app = appMod.initializeApp(config);
  const database = db.getDatabase(app);
  const ref = (path) => db.ref(database, path);
  const roomPath = (code, sub = '') => `${ROOT}/${code}${sub ? '/' + sub : ''}`;
  const presence = {};

  return {
    mode: 'online',

    async getMeta(code) {
      const snap = await db.get(ref(roomPath(code, 'meta')));
      return snap.exists() ? snap.val() : null;
    },
    async getPlayers(code) {
      const snap = await db.get(ref(roomPath(code, 'players')));
      return cleanPlayers(snap.val());
    },
    async createRoom(code, meta) {
      await db.set(ref(roomPath(code)), { meta });
    },
    async updateMeta(code, patch) {
      await db.update(ref(roomPath(code, 'meta')), patch);
    },
    async putPlayer(code, pid, data) {
      await db.set(ref(roomPath(code, `players/${pid}`)), data);
    },
    async updatePlayer(code, pid, patch) {
      await db.update(ref(roomPath(code, `players/${pid}`)), patch);
    },
    async removePlayer(code, pid) {
      if (presence[pid]) {
        await db.onDisconnect(ref(roomPath(code, `players/${pid}/online`))).cancel();
      }
      await db.remove(ref(roomPath(code, `players/${pid}`)));
    },
    async setState(code, state) {
      await db.set(ref(roomPath(code, 'state')), state ? JSON.stringify(state) : null);
    },

    onMeta(code, cb) {
      return db.onValue(ref(roomPath(code, 'meta')), (snap) => cb(snap.val()));
    },
    onPlayers(code, cb) {
      return db.onValue(ref(roomPath(code, 'players')), (snap) => cb(cleanPlayers(snap.val())));
    },
    onState(code, cb) {
      return db.onValue(ref(roomPath(code, 'state')), (snap) => {
        const raw = snap.val();
        cb(raw ? safeParse(raw) : null);
      });
    },

    async sendChat(code, msg) {
      await db.push(ref(roomPath(code, 'chat')), msg);
    },
    onChat(code, cb) {
      const q = db.query(ref(roomPath(code, 'chat')), db.limitToLast(50));
      return db.onChildAdded(q, (snap) => cb({ ...snap.val(), id: snap.key }));
    },
    async sendReaction(code, r) {
      await db.push(ref(roomPath(code, 'reactions')), r);
    },
    onReaction(code, cb) {
      const q = db.query(ref(roomPath(code, 'reactions')), db.limitToLast(5));
      return db.onChildAdded(q, (snap) => cb({ ...snap.val(), id: snap.key }));
    },

    /** Tandai pemain online; otomatis offline saat koneksi putus. */
    setupPresence(code, pid) {
      const onlineRef = ref(roomPath(code, `players/${pid}/online`));
      presence[pid] = true;
      const unsub = db.onValue(ref('.info/connected'), (snap) => {
        if (snap.val() === true) {
          db.onDisconnect(onlineRef).set(false)
            .then(() => db.set(onlineRef, true))
            .catch(() => {});
        }
      });
      return () => {
        unsub();
        delete presence[pid];
        db.onDisconnect(onlineRef).cancel().catch(() => {});
      };
    },
    async goOffline(code, pid) {
      await db.set(ref(roomPath(code, `players/${pid}/online`)), false).catch(() => {});
    },
  };
}

/* =====================================================================
 * BACKEND LOKAL (tanpa server) — localStorage + event "storage"
 * Bisa dipakai lintas tab di browser yang sama untuk uji multiplayer.
 * ===================================================================== */
function createLocalBackend() {
  const PREFIX = 'kdmp_local_room_';
  const listeners = {};

  const load = (code) => safeParse(localStorage.getItem(PREFIX + code));
  const emit = (code, room) => (listeners[code] || new Set()).forEach((fn) => fn(room));
  const save = (code, room) => {
    localStorage.setItem(PREFIX + code, JSON.stringify(room));
    emit(code, room);
  };
  const mutate = (code, fn) => {
    const room = load(code) || { meta: null, players: {}, chat: [], reactions: [], seq: 0 };
    fn(room);
    save(code, room);
  };
  const subscribe = (code, fn) => {
    (listeners[code] ||= new Set()).add(fn);
    queueMicrotask(() => fn(load(code)));
    return () => listeners[code] && listeners[code].delete(fn);
  };

  window.addEventListener('storage', (e) => {
    if (e.key && e.key.startsWith(PREFIX)) {
      const code = e.key.slice(PREFIX.length);
      emit(code, safeParse(e.newValue));
    }
  });

  const watchField = (code, pick, cb) => {
    let last;
    return subscribe(code, (room) => {
      const value = room ? pick(room) : null;
      const key = JSON.stringify(value ?? null);
      if (key !== last) { last = key; cb(value ?? null); }
    });
  };

  const watchList = (code, field, cb, fromNow) => {
    const initial = load(code)?.[field] || [];
    let lastId = fromNow ? initial.reduce((m, x) => Math.max(m, x.id), 0) : 0;
    return subscribe(code, (room) => {
      const list = room?.[field] || [];
      for (const item of list) {
        if (item.id > lastId) { lastId = item.id; cb(item); }
      }
    });
  };

  return {
    mode: 'local',

    async getMeta(code) { return load(code)?.meta || null; },
    async getPlayers(code) { return cleanPlayers(load(code)?.players); },
    async createRoom(code, meta) {
      save(code, { meta, players: {}, chat: [], reactions: [], seq: 0, state: null });
    },
    async updateMeta(code, patch) { mutate(code, (r) => { r.meta = { ...(r.meta || {}), ...patch }; }); },
    async putPlayer(code, pid, data) { mutate(code, (r) => { r.players = r.players || {}; r.players[pid] = data; }); },
    async updatePlayer(code, pid, patch) {
      mutate(code, (r) => { if (r.players?.[pid]) r.players[pid] = { ...r.players[pid], ...patch }; });
    },
    async removePlayer(code, pid) { mutate(code, (r) => { if (r.players) delete r.players[pid]; }); },
    async setState(code, state) { mutate(code, (r) => { r.state = state ? JSON.stringify(state) : null; }); },

    onMeta(code, cb) { return watchField(code, (r) => r.meta, cb); },
    onPlayers(code, cb) { return watchField(code, (r) => r.players || {}, (p) => cb(cleanPlayers(p))); },
    onState(code, cb) {
      return watchField(code, (r) => r.state, (raw) => cb(raw ? safeParse(raw) : null));
    },

    async sendChat(code, msg) {
      mutate(code, (r) => {
        r.seq = (r.seq || 0) + 1;
        r.chat = [...(r.chat || []), { ...msg, id: r.seq }].slice(-60);
      });
    },
    onChat(code, cb) { return watchList(code, 'chat', cb, false); },
    async sendReaction(code, react) {
      mutate(code, (r) => {
        r.seq = (r.seq || 0) + 1;
        r.reactions = [...(r.reactions || []), { ...react, id: r.seq }].slice(-10);
      });
    },
    onReaction(code, cb) { return watchList(code, 'reactions', cb, true); },

    setupPresence(code, pid) {
      this.updatePlayer(code, pid, { online: true });
      const off = () => this.updatePlayer(code, pid, { online: false });
      window.addEventListener('pagehide', off);
      return () => window.removeEventListener('pagehide', off);
    },
    async goOffline(code, pid) { await this.updatePlayer(code, pid, { online: false }); },
  };
}

/* ---------- Helper ---------- */
function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Buang node pemain yang tidak lengkap (mis. sisa onDisconnect). */
function cleanPlayers(raw) {
  const out = {};
  Object.entries(raw || {}).forEach(([id, p]) => {
    if (p && typeof p.name === 'string') out[id] = p;
  });
  return out;
}
