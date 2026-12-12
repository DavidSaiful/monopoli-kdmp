/* =====================================================================
 * p2p-backend.js — MODE ONLINE TANPA SETUP (WebRTC via PeerJS)
 * HP pembuat room menjadi "server" kecil: menyimpan data room dan
 * meneruskan setiap perubahan ke semua pemain. Pemain lain cukup
 * memasukkan kode room. Tidak perlu Firebase / akun apa pun.
 * Antarmuka fungsinya sama persis dengan backend Firebase & Lokal.
 * Catatan: HP pembuat room harus tetap membuka halaman game.
 * ===================================================================== */

const PEERJS_ESM = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/+esm';
const PEERJS_UMD = 'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js';
const ID_PREFIX = 'kdmp-mdmp-v1-';
const HOST_STORE = 'kdmp_p2p_host_';
const HOST_TTL = 12 * 60 * 60 * 1000;
const CONNECT_TIMEOUT = 12000;

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' },
];

async function loadPeerClass() {
  if (window.Peer) return window.Peer;
  try {
    const mod = await import(PEERJS_ESM);
    const P = mod.Peer || mod.default?.Peer || mod.default;
    if (typeof P === 'function') return P;
  } catch (err) { console.warn('[KDMP] ESM PeerJS gagal, coba UMD', err); }
  await new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = PEERJS_UMD; s.onload = res; s.onerror = () => rej(new Error('Gagal memuat PeerJS'));
    document.head.appendChild(s);
  });
  if (!window.Peer) throw new Error('PeerJS tidak tersedia');
  return window.Peer;
}

/** Opsi server PeerJS (default: server publik gratis 0.peerjs.com). */
function peerOptions() {
  let custom = {};
  try { custom = JSON.parse(localStorage.getItem('kdmp_peer_server') || '{}') || {}; } catch { /* abaikan */ }
  return { debug: 1, config: { iceServers: ICE_SERVERS }, ...custom };
}

function status(type, text) {
  window.dispatchEvent(new CustomEvent('kdmp-p2p-status', { detail: { type, text } }));
}

/** Terapkan satu operasi ke objek room (dipakai host & pemain → hasil identik). */
function applyOp(room, op, a) {
  if (op === 'create') return { meta: a[0], players: {}, chat: [], reactions: [], seq: 0, state: null };
  if (!room) return room;
  room.players ||= {};
  switch (op) {
    case 'meta': room.meta = { ...(room.meta || {}), ...a[0] }; break;
    case 'put': room.players[a[0]] = a[1]; break;
    case 'upd': if (room.players[a[0]]) room.players[a[0]] = { ...room.players[a[0]], ...a[1] }; break;
    case 'rm': delete room.players[a[0]]; break;
    case 'state': room.state = a[0]; break;
    case 'chat':
      room.seq = (room.seq || 0) + 1;
      room.chat = [...(room.chat || []), { ...a[0], id: room.seq }].slice(-60);
      break;
    case 'react':
      room.seq = (room.seq || 0) + 1;
      room.reactions = [...(room.reactions || []), { ...a[0], id: room.seq }].slice(-10);
      break;
    default: break;
  }
  return room;
}

function waitOpen(peer) {
  return new Promise((resolve, reject) => {
    if (peer.open) { resolve(peer); return; }
    const t = setTimeout(() => reject(new Error('Tidak bisa terhubung ke server sinyal. Periksa internet.')), CONNECT_TIMEOUT);
    peer.once('open', () => { clearTimeout(t); resolve(peer); });
    peer.once('error', (e) => { clearTimeout(t); reject(e); });
  });
}

function keepAlive(peer) {
  peer.on('disconnected', () => {
    if (peer.destroyed) return;
    setTimeout(() => { try { if (!peer.destroyed && peer.disconnected) peer.reconnect(); } catch { /* abaikan */ } }, 1500);
  });
}

export async function createP2PBackend() {
  const Peer = await loadPeerClass();

  const rooms = {};      // code -> room (salinan lokal, host maupun pemain)
  const listeners = {};  // code -> Set(fn)
  const hosts = {};      // code -> { peer, conns:Set, pidOf:Map }
  const clients = {};    // code -> { conn, ready, pending:Map, pids:Set, alive }
  let clientPeer = null;
  let rid = 0;

  const emit = (code) => (listeners[code] || new Set()).forEach((fn) => { try { fn(rooms[code] || null); } catch (e) { console.error(e); } });
  const subscribe = (code, fn) => {
    (listeners[code] ||= new Set()).add(fn);
    queueMicrotask(() => fn(rooms[code] || null));
    return () => listeners[code] && listeners[code].delete(fn);
  };

  /* ---------------- HOST ---------------- */
  const persistHost = (code) => {
    try { localStorage.setItem(HOST_STORE + code, JSON.stringify({ room: rooms[code], savedAt: Date.now() })); } catch { /* penuh */ }
  };
  const loadPersisted = (code) => {
    try {
      const d = JSON.parse(localStorage.getItem(HOST_STORE + code) || 'null');
      if (d && d.room && d.room.meta && d.room.meta.status !== 'closed' && Date.now() - d.savedAt < HOST_TTL) return d.room;
    } catch { /* abaikan */ }
    return null;
  };

  const hostApply = (code, op, args) => {
    rooms[code] = applyOp(rooms[code], op, args);
    const h = hosts[code];
    if (h) h.conns.forEach((c) => { if (c.open) { try { c.send({ t: 'op', op, args }); } catch { /* abaikan */ } } });
    persistHost(code);
    emit(code);
  };

  async function startHost(code, retries = 6) {
    if (hosts[code]) return hosts[code];
    let lastErr;
    for (let attempt = 0; attempt < retries; attempt++) {
      const peer = new Peer(ID_PREFIX + code, peerOptions());
      try {
        await waitOpen(peer);
        const h = { peer, conns: new Set(), pidOf: new Map() };
        hosts[code] = h;
        keepAlive(peer);
        peer.on('connection', (conn) => handleHostConn(code, conn));
        peer.on('error', (e) => console.warn('[KDMP host]', e.type, e.message));
        return h;
      } catch (err) {
        lastErr = err;
        try { peer.destroy(); } catch { /* abaikan */ }
        // ID masih "dipegang" server setelah reload → tunggu sebentar lalu ulangi
        if (err && err.type === 'unavailable-id') { await new Promise((r) => setTimeout(r, 3000)); continue; }
        throw err;
      }
    }
    throw new Error(lastErr?.type === 'unavailable-id' ? 'Kode room sedang dipakai. Coba buat room baru.' : (lastErr?.message || 'Gagal membuat room'));
  }

  function handleHostConn(code, conn) {
    const h = hosts[code];
    conn.on('open', () => {
      h.conns.add(conn);
      conn.send({ t: 'snap', room: rooms[code] || null });
    });
    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.t === 'hello') {
        (msg.pids || []).forEach((pid) => {
          h.pidOf.set(conn.peer + '|' + pid, pid);
          if (rooms[code]?.players?.[pid]) hostApply(code, 'upd', [pid, { online: true }]);
        });
        return;
      }
      if (msg.t === 'op') {
        try {
          if (msg.op !== 'create') hostApply(code, msg.op, msg.args || []);
          if (msg.op === 'put' && msg.args?.[0]) h.pidOf.set(conn.peer + '|' + msg.args[0], msg.args[0]);
          conn.send({ t: 'ack', rid: msg.rid });
        } catch (err) {
          conn.send({ t: 'ack', rid: msg.rid, error: String(err.message || err) });
        }
      }
    });
    const gone = () => {
      if (!h.conns.has(conn)) return;
      h.conns.delete(conn);
      for (const [key, pid] of [...h.pidOf]) {
        if (key.startsWith(conn.peer + '|')) {
          h.pidOf.delete(key);
          if (rooms[code]?.players?.[pid]) hostApply(code, 'upd', [pid, { online: false }]);
        }
      }
    };
    conn.on('close', gone);
    conn.on('error', gone);
  }

  /* ---------------- PEMAIN (CLIENT) ---------------- */
  async function getClientPeer() {
    if (clientPeer && !clientPeer.destroyed) {
      if (clientPeer.open) return clientPeer;
      if (clientPeer.disconnected) { try { clientPeer.reconnect(); } catch { /* abaikan */ } }
      return waitOpen(clientPeer);
    }
    clientPeer = new Peer(peerOptions());
    keepAlive(clientPeer);
    clientPeer.on('error', (e) => {
      // peer-unavailable: room tidak ada / host offline
      const m = String(e.message || '').match(/peer\s+(\S+)/i);
      if (e.type === 'peer-unavailable' && m) {
        const code = m[1].replace(ID_PREFIX, '');
        clients[code]?.fail?.(Object.assign(new Error('Room tidak ditemukan'), { type: 'peer-unavailable' }));
      }
    });
    return waitOpen(clientPeer);
  }

  function connectClient(code) {
    const existing = clients[code];
    if (existing && existing.alive) return existing.ready;
    const c = existing || { pending: new Map(), pids: new Set(), alive: false, wanted: true };
    clients[code] = c;
    c.ready = (async () => {
      const peer = await getClientPeer();
      return new Promise((resolve, reject) => {
        const conn = peer.connect(ID_PREFIX + code, { reliable: true, serialization: 'json' });
        c.conn = conn;
        let done = false;
        const finish = (err, val) => {
          if (done) return; done = true; clearTimeout(timer); c.fail = null;
          if (err) { try { conn.close(); } catch { /* abaikan */ } reject(err); } else resolve(val);
        };
        const timer = setTimeout(() => finish(new Error('Room tidak ditemukan atau HP host tidak bisa dihubungi')), CONNECT_TIMEOUT);
        c.fail = (err) => finish(err);
        conn.on('data', (msg) => {
          if (!msg || typeof msg !== 'object') return;
          if (msg.t === 'snap') {
            rooms[code] = msg.room;
            c.alive = true;
            if (c.pids.size) conn.send({ t: 'hello', pids: [...c.pids] });
            emit(code);
            finish(null, rooms[code]);
          } else if (msg.t === 'op') {
            rooms[code] = applyOp(rooms[code], msg.op, msg.args || []);
            emit(code);
          } else if (msg.t === 'ack') {
            const p = c.pending.get(msg.rid);
            if (p) { c.pending.delete(msg.rid); msg.error ? p.reject(new Error(msg.error)) : p.resolve(); }
          }
        });
        conn.on('error', (e) => finish(e));
        conn.on('close', () => {
          const wasAlive = c.alive;
          c.alive = false;
          c.pending.forEach((p) => p.reject(new Error('Koneksi ke host terputus')));
          c.pending.clear();
          finish(new Error('Koneksi ke host terputus'));
          if (wasAlive && c.wanted) {
            status('warn', 'Koneksi ke host terputus, mencoba menyambung ulang…');
            scheduleReconnect(code);
          }
        });
      });
    })();
    c.ready.catch(() => {});
    return c.ready;
  }

  function scheduleReconnect(code, tries = 0) {
    const c = clients[code];
    if (!c || !c.wanted || c.alive || tries > 40) {
      if (tries > 40) status('err', 'Host tidak bisa dihubungi. Pastikan HP pembuat room masih membuka game.');
      return;
    }
    setTimeout(async () => {
      try {
        await connectClient(code);
        status('ok', 'Tersambung kembali ke host');
      } catch { scheduleReconnect(code, tries + 1); }
    }, 3000);
  }

  async function send(code, op, args) {
    if (hosts[code]) { hostApply(code, op, args); return; }
    await connectClient(code);
    const c = clients[code];
    if (!c || !c.alive || !c.conn?.open) throw new Error('Tidak terhubung ke host room');
    const id = ++rid;
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => { c.pending.delete(id); reject(new Error('Host tidak merespons')); }, 15000);
      c.pending.set(id, { resolve: () => { clearTimeout(t); resolve(); }, reject: (e) => { clearTimeout(t); reject(e); } });
      c.conn.send({ t: 'op', op, args, rid: id });
    });
  }

  /** Pastikan data room tersedia: host lokal, host yang dipulihkan, atau sambung ke host. */
  async function ensureRoom(code) {
    if (hosts[code]) return rooms[code] || null;
    const persisted = loadPersisted(code);
    if (persisted) {
      rooms[code] = persisted;
      try { await startHost(code); return rooms[code]; } catch (err) { console.warn('[KDMP] gagal memulihkan host', err); delete rooms[code]; }
    }
    try { return await connectClient(code); } catch { return null; }
  }

  const watchField = (code, pick, cb) => {
    let last;
    return subscribe(code, (room) => {
      const value = room ? pick(room) : null;
      const key = JSON.stringify(value ?? null);
      if (key !== last) { last = key; cb(value ?? null); }
    });
  };
  const watchList = (code, field, cb, fromNow) => {
    const initial = rooms[code]?.[field] || [];
    let lastId = fromNow ? initial.reduce((m, x) => Math.max(m, x.id), 0) : 0;
    return subscribe(code, (room) => {
      for (const item of room?.[field] || []) {
        if (item.id > lastId) { lastId = item.id; cb(item); }
      }
    });
  };

  return {
    mode: 'p2p',

    async getMeta(code) { return (await ensureRoom(code))?.meta || null; },
    async getPlayers(code) { return cleanPlayers((await ensureRoom(code))?.players); },
    async createRoom(code, meta) {
      rooms[code] = applyOp(null, 'create', [meta]);
      try { await startHost(code, 1); } catch (err) { delete rooms[code]; throw err; }
      persistHost(code);
      emit(code);
    },
    async updateMeta(code, patch) { await send(code, 'meta', [patch]); },
    async putPlayer(code, pid, data) {
      if (clients[code]) clients[code].pids.add(pid);
      await send(code, 'put', [pid, data]);
    },
    async updatePlayer(code, pid, patch) { await send(code, 'upd', [pid, patch]); },
    async removePlayer(code, pid) {
      if (clients[code]) clients[code].pids.delete(pid);
      await send(code, 'rm', [pid]);
    },
    async setState(code, state) { await send(code, 'state', [state ? JSON.stringify(state) : null]); },

    onMeta(code, cb) { return watchField(code, (r) => r.meta, cb); },
    onPlayers(code, cb) { return watchField(code, (r) => r.players || {}, (p) => cb(cleanPlayers(p))); },
    onState(code, cb) { return watchField(code, (r) => r.state, (raw) => cb(raw ? safeParse(raw) : null)); },

    async sendChat(code, msg) { await send(code, 'chat', [msg]); },
    onChat(code, cb) { return watchList(code, 'chat', cb, false); },
    async sendReaction(code, r) { await send(code, 'react', [r]); },
    onReaction(code, cb) { return watchList(code, 'reactions', cb, true); },

    setupPresence(code, pid) {
      const c = clients[code];
      if (hosts[code]) {
        if (rooms[code]?.players?.[pid]) hostApply(code, 'upd', [pid, { online: true }]);
      } else if (c) {
        c.pids.add(pid); c.wanted = true;
        if (c.alive && c.conn?.open) c.conn.send({ t: 'hello', pids: [pid] });
      }
      return () => {};
    },
    async goOffline(code, pid) {
      await this.updatePlayer(code, pid, { online: false }).catch(() => {});
    },
  };
}

function safeParse(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function cleanPlayers(raw) {
  const out = {};
  Object.entries(raw || {}).forEach(([id, p]) => { if (p && typeof p.name === 'string') out[id] = p; });
  return out;
}
