/* =====================================================================
 * game.js — MONOPOLI DESA MERAH PUTIH: Sinergi KDMP & MBG
 * Logika multiplayer, giliran, Bot AI, chat/reaksi, investasi unit usaha,
 * dan audit/pengawasan.
 *
 * Model sinkronisasi:
 * - Seluruh state permainan disimpan sebagai satu objek di rooms/{KODE}/state.
 * - Hanya pemain yang sedang mendapat giliran yang boleh menulis state
 *   (proteksi giliran). Giliran Bot dijalankan oleh "pengendali bot"
 *   = host bila online, atau pemain manusia online paling awal bergabung.
 * - Setiap aksi menghasilkan daftar `events` (dadu, langkah, kartu, suara)
 *   yang diputar ulang sebagai animasi di semua perangkat.
 * ===================================================================== */
import {
  createBackend, parseConfigText, testConnection, saveRuntimeConfig, clearRuntimeConfig,
  getConfigSource, getActiveConfig, encodeConfig,
} from './firebase-config.js?v=20261212c';
import {
  TILES, GROUPS, CARDS, DECK_INFO, DIST_RENT, INFRA_MULT,
  START_MONEY, GO_SALARY, AUDIT_INDEX, AUDIT_FINE, MAX_AUDIT_TRIES,
  MIN_PLAYERS, MAX_PLAYERS, UNMORTGAGE_RATE, UNIT_NAME, TOP_UNIT_NAME,
  PLAYER_COLORS, PLAYER_TOKENS, BOT_NAMES, BOT_LINES, REACTIONS,
} from './kdmp-mbg-data.js?v=20261212c';
import { sfx } from './sound.js?v=20261212c';

/* =====================================================================
 * UTILITAS
 * ===================================================================== */
const $ = (id) => document.getElementById(id);
const SPEED = Math.max(1, Number(new URLSearchParams(location.search).get('speed')) || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wait = (ms) => (document.hidden ? Promise.resolve() : sleep(ms / SPEED));
const clone = (o) => JSON.parse(JSON.stringify(o));
const rand = (arr) => arr[Math.floor(Math.random() * arr.length)];
const rupiah = (n) => 'Rp ' + Math.round(n).toLocaleString('id-ID');
function shortMoney(n) {
  const a = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (a >= 1e6) return `${sign}${(a / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 2 })} Jt`;
  if (a >= 1e3) return `${sign}${Math.round(a / 1e3)} Rb`;
  return `${sign}${a}`;
}
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeColor = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#475569');
const uid = (p) => `${p}_${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-4)}`;
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
function genCode(len = 5) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  return Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}
function getPid() {
  let id = sessionStorage.getItem('kdmp_pid');
  if (!id) { id = uid('u'); sessionStorage.setItem('kdmp_pid', id); }
  return id;
}

/* Indeks bantu */
const GROUP_TILES = {};
TILES.forEach((t, i) => { if (t.type === 'property') (GROUP_TILES[t.group] ||= []).push(i); });
const DIST_TILES = TILES.map((t, i) => (t.type === 'distribution' ? i : -1)).filter((i) => i >= 0);
const INFRA_TILES = TILES.map((t, i) => (t.type === 'infra' ? i : -1)).filter((i) => i >= 0);
const BUYABLE = new Set(['property', 'distribution', 'infra']);

/* =====================================================================
 * STATE APLIKASI (lokal per perangkat)
 * ===================================================================== */
const App = {
  backend: null,
  me: { id: getPid(), name: '' },
  code: null,
  meta: null,
  players: {},
  state: null,     // state terbaru dari server
  shown: null,     // state yang sedang ditampilkan (setelah animasi)
  unsubs: [],
  joinTs: Date.now(),
  animQueue: Promise.resolve(),
  animating: false,
  dpos: {},        // posisi pion yang ditampilkan
  botTimer: null,
  turnTimer: null, // { key, at, warned } — batas waktu langkah pemain manusia
  modalTile: null,
  finPid: null,
  chatSeen: new Set(),
  winShownFor: null,
  busy: false,
};

/* =====================================================================
 * LOGIKA PERMAINAN (fungsi murni terhadap salinan state `s`)
 * ===================================================================== */
const curId = (s) => s.order[s.turn];
const log = (s, text) => s.log.push({ t: Date.now(), text });
const ev = (s, e) => s.events.push(e);
const fx = (s, name) => ev(s, { t: 'sfx', name });
const ownedIdx = (s, pid) => Object.keys(s.props).map(Number).filter((i) => s.props[i].owner === pid);

function ownsGroup(s, pid, group) {
  return GROUP_TILES[group].every((i) => s.props[i]?.owner === pid);
}
function groupHasBuildings(s, group) {
  return GROUP_TILES[group].some((i) => (s.props[i]?.level || 0) > 0);
}
function countOwned(s, pid, list) {
  return list.filter((i) => s.props[i]?.owner === pid).length;
}

function rentFor(s, idx, diceTotal) {
  const t = TILES[idx];
  const pr = s.props[idx];
  if (!pr || pr.mortgaged) return 0;
  if (t.type === 'property') {
    if (pr.level > 0) return t.rent[pr.level];
    return t.rent[0] * (ownsGroup(s, pr.owner, t.group) ? 2 : 1);
  }
  if (t.type === 'distribution') {
    const n = countOwned(s, pr.owner, DIST_TILES);
    return DIST_RENT[Math.max(0, n - 1)];
  }
  if (t.type === 'infra') {
    const n = countOwned(s, pr.owner, INFRA_TILES);
    return diceTotal * INFRA_MULT[Math.max(0, n - 1)];
  }
  return 0;
}

/* ---------- Laporan keuangan & Pinjaman KUR ---------- */
const KUR_AMOUNT = 5_000_000;   // plafon per paket
const KUR_MAX = 2;              // maks. paket berjalan bersamaan
const KUR_TENOR = 5;            // angsuran tiap melewati MULAI
const KUR_RATE = 0.06;          // bunga flat 6% per paket
const KUR_POKOK = KUR_AMOUNT / KUR_TENOR;
const KUR_BUNGA = Math.round((KUR_AMOUNT * KUR_RATE) / KUR_TENOR);

const FIN_CATS = {
  in: {
    shu: '💰 SHU & Dana Desa (MULAI)', bagi: '🤝 Bagi hasil diterima', kartu: '🃏 Kartu Dana Desa/BGN',
    bazar: '🎪 Kas Panen Raya', jual: '🔻 Jual unit usaha', gadai: '🏦 Gadai aset', kur: '🏛️ Pencairan KUR',
  },
  out: {
    invest: '🏪 Beli aset/unit usaha', bangun: '🏗️ Bangun Gerai/SPPG', bagi: '💸 Bagi hasil dibayar',
    pajak: '🧾 Pajak & retribusi', kartu: '🃏 Kartu Dana Desa/BGN', denda: '🔍 Denda audit',
    tebus: '🔓 Tebus gadai', kurPokok: '🏛️ Angsuran pokok KUR', kurBunga: '📈 Bunga KUR',
  },
};

function finOf(p) {
  if (!p.fin) p.fin = { in: {}, out: {}, tx: [] };
  return p.fin;
}
/** Catat arus kas pemain: dir 'in' | 'out'. */
function book(s, pid, dir, cat, amount, note = '') {
  if (!pid || !s.p[pid] || !(amount > 0)) return;
  const f = finOf(s.p[pid]);
  f[dir][cat] = (f[dir][cat] || 0) + amount;
  f.tx.push({ n: s.turnCount, d: dir, c: cat, a: amount, k: note });
  if (f.tx.length > 25) f.tx = f.tx.slice(-25);
}
const kurDebt = (p) => (p.loans || []).reduce((sum, l) => sum + l.left * l.pokok, 0);

function netWorth(s, pid) {
  const p = s.p[pid];
  let total = p.money - kurDebt(p);
  ownedIdx(s, pid).forEach((i) => {
    const t = TILES[i];
    const pr = s.props[i];
    total += pr.mortgaged ? t.price - t.mortgage : t.price;
    if (t.type === 'property') total += pr.level * GROUPS[t.group].houseCost;
  });
  return total;
}

function credit(s, pid, amount, cat = 'kartu', note = '') {
  s.p[pid].money += amount;
  book(s, pid, 'in', cat, amount, note);
}

/** Jual unit & gadaikan aset otomatis bila dana kurang. */
function raiseFunds(s, pid, need) {
  const p = s.p[pid];
  let sold = 0;
  let mortgaged = 0;
  while (p.money < need) {
    const withBuildings = ownedIdx(s, pid).filter((i) => s.props[i].level > 0);
    if (!withBuildings.length) break;
    withBuildings.sort((a, b) => s.props[b].level - s.props[a].level || TILES[a].price - TILES[b].price);
    const i = withBuildings[0];
    s.props[i].level -= 1;
    p.money += GROUPS[TILES[i].group].houseCost / 2;
    book(s, pid, 'in', 'jual', GROUPS[TILES[i].group].houseCost / 2, `Likuidasi ${TILES[i].short || TILES[i].name}`);
    sold++;
  }
  while (p.money < need) {
    const candidates = ownedIdx(s, pid)
      .filter((i) => !s.props[i].mortgaged && s.props[i].level === 0)
      .filter((i) => TILES[i].type !== 'property' || !groupHasBuildings(s, TILES[i].group))
      .sort((a, b) => TILES[a].price - TILES[b].price);
    if (!candidates.length) break;
    const i = candidates[0];
    s.props[i].mortgaged = true;
    p.money += TILES[i].mortgage;
    book(s, pid, 'in', 'gadai', TILES[i].mortgage, `Likuidasi ${TILES[i].short || TILES[i].name}`);
    mortgaged++;
  }
  if (sold || mortgaged) {
    log(s, `⚙️ Likuidasi otomatis ${p.name}: ${sold} unit dijual, ${mortgaged} aset digadaikan.`);
  }
}

function declareBankrupt(s, pid, to) {
  const p = s.p[pid];
  const toPlayer = to && to !== 'bank' && to !== 'pot' ? to : null;
  if (toPlayer) { s.p[toPlayer].money += p.money; book(s, toPlayer, 'in', 'bagi', p.money, `Sisa dana ${p.name} (bangkrut)`); }
  else if (to === 'pot') s.pot += p.money;
  p.loans = [];
  ownedIdx(s, pid).forEach((i) => {
    if (toPlayer) { s.props[i].owner = toPlayer; s.props[i].level = 0; }
    else delete s.props[i];
  });
  p.money = 0;
  p.bankrupt = true;
  p.inAudit = false;
  p.freeCards = 0;
  log(s, `💥 ${p.name} BANGKRUT!${toPlayer ? ` Seluruh aset dialihkan ke ${s.p[toPlayer].name}.` : ' Aset kembali ke desa.'}`);
  fx(s, 'bankrupt');
}

/** Tagih pembayaran. `to`: 'bank' | 'pot' | id pemain. Return false jika bangkrut. */
function charge(s, pid, amount, to, cat = 'kartu', note = '') {
  const p = s.p[pid];
  if (amount <= 0 || p.bankrupt) return true;
  if (p.money < amount) raiseFunds(s, pid, amount);
  if (p.money >= amount) {
    p.money -= amount;
    book(s, pid, 'out', cat, amount, note);
    if (to === 'pot') s.pot += amount;
    else if (to && to !== 'bank') {
      s.p[to].money += amount;
      book(s, to, 'in', cat === 'bagi' ? 'bagi' : 'kartu', amount, `dari ${p.name}${note ? ` · ${note}` : ''}`);
    }
    return true;
  }
  declareBankrupt(s, pid, to);
  return false;
}

/** Gerak maju/mundur. Maju melewati MULAI = SHU & Dana Desa. */
function moveSteps(s, pid, steps) {
  const p = s.p[pid];
  const from = p.pos;
  const to = ((from + steps) % 40 + 40) % 40;
  p.pos = to;
  ev(s, { t: 'move', pid, to, walk: steps > 0 });
  if (steps > 0 && to < from) {
    credit(s, pid, GO_SALARY, 'shu', 'Lewat MULAI');
    log(s, `💰 ${p.name} melewati MULAI: pencairan SHU & Dana Desa ${rupiah(GO_SALARY)}.`);
    fx(s, 'coin');
    payKurInstallments(s, pid);
  }
}
/** Angsuran KUR otomatis setiap melewati MULAI (pokok + bunga per paket). */
function payKurInstallments(s, pid) {
  const p = s.p[pid];
  if (!p.loans?.length) return;
  for (const loan of [...p.loans]) {
    if (p.bankrupt) return;
    const total = loan.pokok + loan.bunga;
    const no = loan.tenor - loan.left + 1;
    if (!charge(s, pid, loan.pokok, 'bank', 'kurPokok', `Angsuran ${no}/${loan.tenor}`)) return;
    if (!charge(s, pid, loan.bunga, 'bank', 'kurBunga', `Angsuran ${no}/${loan.tenor}`)) return;
    loan.left -= 1;
    log(s, `🏛️ ${p.name} membayar angsuran KUR ke-${no}/${loan.tenor}: ${rupiah(total)} (pokok ${rupiah(loan.pokok)} + bunga ${rupiah(loan.bunga)}).`);
  }
  const before = p.loans.length;
  p.loans = p.loans.filter((l) => l.left > 0);
  if (p.loans.length < before) log(s, `✅ ${p.name} melunasi ${before - p.loans.length} paket KUR.`);
}

function moveToTile(s, pid, idx) {
  const steps = (idx - s.p[pid].pos + 40) % 40;
  if (steps > 0) moveSteps(s, pid, steps);
}

function sendToAudit(s, pid) {
  const p = s.p[pid];
  p.pos = AUDIT_INDEX;
  p.inAudit = true;
  p.auditTries = 0;
  s.doubles = 0;
  s.extraRoll = false;
  ev(s, { t: 'move', pid, to: AUDIT_INDEX, walk: false });
  fx(s, 'alarm');
  log(s, `🚨 ${p.name} masuk ruang AUDIT INSPEKTORAT / BPK!`);
}

function landOn(s, pid, diceTotal, depth = 0, opts = {}) {
  const p = s.p[pid];
  if (p.bankrupt || depth > 3) return;
  const idx = p.pos;
  const t = TILES[idx];

  switch (t.type) {
    case 'property':
    case 'distribution':
    case 'infra': {
      const pr = s.props[idx];
      if (!pr) {
        s.pending = { tile: idx };
        log(s, `📍 ${p.name} singgah di ${t.name} (belum dimiliki, harga ${rupiah(t.price)}).`);
      } else if (pr.owner === pid) {
        log(s, `📍 ${p.name} mengecek unit usahanya sendiri: ${t.name}.`);
      } else if (pr.mortgaged) {
        log(s, `📍 ${t.name} sedang digadaikan — ${p.name} bebas bagi hasil.`);
      } else {
        let rent = rentFor(s, idx, diceTotal);
        if (opts.doubleRent) rent *= 2;
        const owner = s.p[pr.owner];
        log(s, `💸 ${p.name} membayar bagi hasil ${rupiah(rent)} kepada ${owner.name} (${t.short}).`);
        fx(s, 'pay');
        charge(s, pid, rent, pr.owner, 'bagi', t.short || t.name);
      }
      break;
    }
    case 'danadesa':
      drawCard(s, pid, 'dana', diceTotal, depth);
      break;
    case 'bgn':
      drawCard(s, pid, 'bgn', diceTotal, depth);
      break;
    case 'tax':
      log(s, `🧾 ${p.name} membayar ${t.name} ${rupiah(t.amount)} ke kas Bazar Desa.`);
      fx(s, 'pay');
      charge(s, pid, t.amount, 'pot', 'pajak', t.name);
      break;
    case 'bazar':
      if (s.pot > 0) {
        log(s, `🎪 PANEN RAYA! ${p.name} mengambil kas kontribusi pangan ${rupiah(s.pot)}.`);
        credit(s, pid, s.pot, 'bazar', 'Panen Raya');
        s.pot = 0;
        fx(s, 'coin');
      } else {
        log(s, `🎪 ${p.name} beristirahat di Panen Raya & Bazar Desa.`);
      }
      break;
    case 'gotoaudit':
      log(s, `🚨 ${p.name} KENA AUDIT KEUANGAN!`);
      sendToAudit(s, pid);
      break;
    case 'audit':
      log(s, `👀 ${p.name} hanya berkunjung ke kantor Inspektorat.`);
      break;
    default:
      break;
  }
}

function drawCard(s, pid, key, diceTotal, depth) {
  const deck = s.decks[key];
  if (deck.ptr >= deck.order.length) {
    deck.order = shuffle(CARDS[key].map((_, i) => i));
    deck.ptr = 0;
  }
  const card = CARDS[key][deck.order[deck.ptr++]];
  const p = s.p[pid];
  ev(s, { t: 'card', deck: key, text: card.text, name: p.name });
  log(s, `${DECK_INFO[key].icon} ${DECK_INFO[key].title} → ${p.name}: ${card.text}`);

  switch (card.type) {
    case 'money':
      if (card.amount >= 0) { credit(s, pid, card.amount, 'kartu', DECK_INFO[key].title); fx(s, 'coin'); }
      else { fx(s, 'pay'); charge(s, pid, -card.amount, 'pot', 'kartu', DECK_INFO[key].title); }
      break;
    case 'goto':
      if (card.to === p.pos) break;
      moveToTile(s, pid, card.to);
      landOn(s, pid, diceTotal, depth + 1);
      break;
    case 'move':
      moveSteps(s, pid, card.steps);
      landOn(s, pid, diceTotal, depth + 1);
      break;
    case 'audit':
      sendToAudit(s, pid);
      break;
    case 'free':
      p.freeCards += 1;
      fx(s, 'coin');
      break;
    case 'repair': {
      let units = 0;
      let tops = 0;
      ownedIdx(s, pid).forEach((i) => {
        const lv = s.props[i].level || 0;
        if (lv === 5) tops++;
        else units += lv;
      });
      const total = units * card.unit + tops * card.top;
      if (total > 0) {
        log(s, `🔧 ${p.name}: ${units} gerai & ${tops} sentra → bayar ${rupiah(total)}.`);
        fx(s, 'pay');
        charge(s, pid, total, 'pot', 'kartu', 'Pemeliharaan unit');
      } else {
        log(s, `🔧 ${p.name} belum punya unit bangunan, tidak perlu membayar.`);
      }
      break;
    }
    case 'collectEach':
      s.order.forEach((oid) => {
        if (oid !== pid && !s.p[oid].bankrupt) charge(s, oid, card.amount, pid, 'kartu', DECK_INFO[key].title);
      });
      fx(s, 'coin');
      break;
    case 'payEach':
      fx(s, 'pay');
      for (const oid of s.order) {
        if (oid !== pid && !s.p[oid].bankrupt) {
          if (!charge(s, pid, card.amount, oid, 'kartu', DECK_INFO[key].title)) break;
        }
      }
      break;
    case 'nearestDist': {
      const next = DIST_TILES.find((i) => i > p.pos) ?? DIST_TILES[0];
      moveToTile(s, pid, next);
      landOn(s, pid, diceTotal, depth + 1, { doubleRent: true });
      break;
    }
    default:
      break;
  }
}

function nextTurn(s) {
  if (s.phase === 'ended') return;
  let i = s.turn;
  for (let k = 0; k < s.order.length; k++) {
    i = (i + 1) % s.order.length;
    if (!s.p[s.order[i]].bankrupt) break;
  }
  s.turn = i;
  s.phase = 'roll';
  s.doubles = 0;
  s.extraRoll = false;
  s.pending = null;
  s.afk = null;
  s.turnCount += 1;
  const np = s.p[curId(s)];
  log(s, `➡️ Giliran ${np.name}${np.inAudit ? ' (sedang diaudit)' : ''}.`);
}

function checkWinner(s) {
  if (s.phase === 'ended') return;
  const alive = s.order.filter((id) => !s.p[id].bankrupt);
  if (alive.length <= 1) {
    s.winner = alive[0] || null;
    s.phase = 'ended';
    s.pending = null;
    if (s.winner) log(s, `🏆 ${s.p[s.winner].name} menjadi Koperasi Terbaik se-Nusantara!`);
    fx(s, 'win');
  }
}

/* ---------- Aksi pemain (dipanggil lewat act) ---------- */
function doRoll(s) {
  if (s.phase !== 'roll') return false;
  const pid = curId(s);
  const p = s.p[pid];
  const d = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
  const total = d[0] + d[1];
  const dbl = d[0] === d[1];
  s.dice = d;
  ev(s, { t: 'dice', d });
  log(s, `🎲 ${p.name} melempar ${d[0]} + ${d[1]} = ${total}${dbl ? ' (KEMBAR!)' : ''}.`);

  if (p.inAudit) {
    s.extraRoll = false;
    if (dbl) {
      p.inAudit = false;
      p.auditTries = 0;
      log(s, `✅ ${p.name} lolos pemeriksaan audit dengan dadu kembar!`);
      fx(s, 'coin');
      moveSteps(s, pid, total);
      landOn(s, pid, total);
    } else {
      p.auditTries += 1;
      if (p.auditTries >= MAX_AUDIT_TRIES) {
        log(s, `🧾 ${p.name} gagal 3 kali, wajib membayar denda administrasi ${rupiah(AUDIT_FINE)}.`);
        fx(s, 'pay');
        if (charge(s, pid, AUDIT_FINE, 'pot', 'denda', 'Gagal audit 3x')) {
          p.inAudit = false;
          p.auditTries = 0;
          moveSteps(s, pid, total);
          landOn(s, pid, total);
        }
      } else {
        log(s, `🔍 ${p.name} masih diperiksa (percobaan ${p.auditTries}/${MAX_AUDIT_TRIES}).`);
      }
    }
  } else {
    if (dbl) {
      s.doubles += 1;
      if (s.doubles >= 3) {
        log(s, `⚠️ ${p.name} tiga kali kembar beruntun — terindikasi manipulasi laporan!`);
        sendToAudit(s, pid);
        s.phase = 'action';
        return true;
      }
    }
    moveSteps(s, pid, total);
    landOn(s, pid, total);
    s.extraRoll = dbl && !p.inAudit && !p.bankrupt;
  }
  s.phase = s.pending ? 'buy' : (s.extraRoll ? 'roll' : 'action');
  return true;
}

function doBuy(s) {
  if (s.phase !== 'buy' || !s.pending) return false;
  const pid = curId(s);
  const idx = s.pending.tile;
  const t = TILES[idx];
  const p = s.p[pid];
  if (p.money < t.price || s.props[idx]) return false;
  p.money -= t.price;
  book(s, pid, 'out', 'invest', t.price, t.short || t.name);
  s.props[idx] = { owner: pid, level: 0, mortgaged: false };
  log(s, `🏪 ${p.name} berinvestasi pada ${t.name} senilai ${rupiah(t.price)}.`);
  fx(s, 'invest');
  if (t.type === 'property' && ownsGroup(s, pid, t.group)) {
    log(s, `⭐ ${p.name} menguasai ${GROUPS[t.group].label}! Bagi hasil 2x & bisa membangun ${UNIT_NAME}.`);
  }
  s.pending = null;
  s.phase = s.extraRoll ? 'roll' : 'action';
  return true;
}

function doSkip(s) {
  if (s.phase !== 'buy') return false;
  const p = s.p[curId(s)];
  if (s.pending) log(s, `⏭️ ${p.name} tidak membeli ${TILES[s.pending.tile].name}.`);
  s.pending = null;
  s.phase = s.extraRoll ? 'roll' : 'action';
  return true;
}

function doPayFine(s) {
  const p = s.p[curId(s)];
  if (s.phase !== 'roll' || !p.inAudit || p.money < AUDIT_FINE) return false;
  charge(s, p.id, AUDIT_FINE, 'pot', 'denda', 'Bebas audit');
  p.inAudit = false;
  p.auditTries = 0;
  log(s, `🧾 ${p.name} membayar denda administrasi ${rupiah(AUDIT_FINE)} dan bebas dari audit.`);
  fx(s, 'pay');
  return true;
}

function doUseFree(s) {
  const p = s.p[curId(s)];
  if (s.phase !== 'roll' || !p.inAudit || p.freeCards < 1) return false;
  p.freeCards -= 1;
  p.inAudit = false;
  p.auditTries = 0;
  log(s, `🎫 ${p.name} memakai Kartu Bebas Audit.`);
  fx(s, 'coin');
  return true;
}

function doEndTurn(s) {
  if (s.phase !== 'action') return false;
  nextTurn(s);
  return true;
}

/* ---------- Kelola aset ---------- */
function canManage(s, pid) {
  return s && s.phase !== 'ended' && curId(s) === pid && (s.phase === 'roll' || s.phase === 'action');
}
function canBuild(s, pid, idx) {
  const t = TILES[idx];
  const pr = s.props[idx];
  if (!t || t.type !== 'property' || !pr || pr.owner !== pid) return false;
  if (!ownsGroup(s, pid, t.group)) return false;
  const g = GROUP_TILES[t.group];
  if (g.some((i) => s.props[i].mortgaged)) return false;
  if (pr.level >= 5) return false;
  const minLevel = Math.min(...g.map((i) => s.props[i].level));
  if (pr.level > minLevel) return false;
  return s.p[pid].money >= GROUPS[t.group].houseCost;
}
function canSell(s, pid, idx) {
  const t = TILES[idx];
  const pr = s.props[idx];
  if (!t || t.type !== 'property' || !pr || pr.owner !== pid || pr.level <= 0) return false;
  const maxLevel = Math.max(...GROUP_TILES[t.group].map((i) => s.props[i]?.level || 0));
  return pr.level === maxLevel;
}
function canMortgage(s, pid, idx) {
  const t = TILES[idx];
  const pr = s.props[idx];
  if (!pr || pr.owner !== pid || pr.mortgaged) return false;
  if (t.type === 'property' && groupHasBuildings(s, t.group)) return false;
  return true;
}
const unmortgageCost = (idx) => Math.ceil(TILES[idx].mortgage * UNMORTGAGE_RATE);
function canUnmortgage(s, pid, idx) {
  const pr = s.props[idx];
  return !!pr && pr.owner === pid && pr.mortgaged && s.p[pid].money >= unmortgageCost(idx);
}

function doBuild(s, idx) {
  const pid = curId(s);
  if (!canManage(s, pid) || !canBuild(s, pid, idx)) return false;
  const t = TILES[idx];
  const cost = GROUPS[t.group].houseCost;
  s.p[pid].money -= cost;
  book(s, pid, 'out', 'bangun', cost, t.short || t.name);
  s.props[idx].level += 1;
  const lv = s.props[idx].level;
  log(s, lv === 5
    ? `🏭 ${s.p[pid].name} meningkatkan ${t.name} menjadi ${TOP_UNIT_NAME}! (${rupiah(cost)})`
    : `🏗️ ${s.p[pid].name} membangun ${UNIT_NAME} ke-${lv} di ${t.name} (${rupiah(cost)}).`);
  fx(s, 'invest');
  return true;
}
function doSell(s, idx) {
  const pid = curId(s);
  if (!canManage(s, pid) || !canSell(s, pid, idx)) return false;
  const t = TILES[idx];
  const value = GROUPS[t.group].houseCost / 2;
  s.props[idx].level -= 1;
  s.p[pid].money += value;
  book(s, pid, 'in', 'jual', value, t.short || t.name);
  log(s, `🔻 ${s.p[pid].name} menjual 1 unit di ${t.name} (+${rupiah(value)}).`);
  fx(s, 'coin');
  return true;
}
function doMortgage(s, idx) {
  const pid = curId(s);
  if (!canManage(s, pid) || !canMortgage(s, pid, idx)) return false;
  s.props[idx].mortgaged = true;
  s.p[pid].money += TILES[idx].mortgage;
  book(s, pid, 'in', 'gadai', TILES[idx].mortgage, TILES[idx].short || TILES[idx].name);
  log(s, `🏦 ${s.p[pid].name} menggadaikan ${TILES[idx].name} (+${rupiah(TILES[idx].mortgage)}).`);
  fx(s, 'coin');
  return true;
}
function doUnmortgage(s, idx) {
  const pid = curId(s);
  if (!canManage(s, pid) || !canUnmortgage(s, pid, idx)) return false;
  const cost = unmortgageCost(idx);
  s.props[idx].mortgaged = false;
  s.p[pid].money -= cost;
  book(s, pid, 'out', 'tebus', cost, TILES[idx].short || TILES[idx].name);
  log(s, `🔓 ${s.p[pid].name} menebus gadai ${TILES[idx].name} (${rupiah(cost)}).`);
  fx(s, 'pay');
  return true;
}

/* ---------- Pinjaman KUR ---------- */
function canTakeKur(s, pid) {
  const p = s?.p[pid];
  return !!p && !p.bankrupt && s.phase !== 'ended' && curId(s) === pid
    && ['roll', 'action', 'buy'].includes(s.phase) && (p.loans || []).length < KUR_MAX;
}
function doTakeKur(s) {
  const pid = curId(s);
  if (!canTakeKur(s, pid)) return false;
  const p = s.p[pid];
  (p.loans ||= []).push({ pokok: KUR_POKOK, bunga: KUR_BUNGA, tenor: KUR_TENOR, left: KUR_TENOR, at: s.turnCount });
  p.money += KUR_AMOUNT;
  book(s, pid, 'in', 'kur', KUR_AMOUNT, `Paket ${p.loans.length}`);
  log(s, `🏛️ ${p.name} menerima pinjaman KUR ${rupiah(KUR_AMOUNT)} untuk tambah modal (angsuran ${rupiah(KUR_POKOK + KUR_BUNGA)} × ${KUR_TENOR} tiap lewat MULAI).`);
  fx(s, 'coin');
  return true;
}
function kurPayoff(p) { return p.loans?.length ? p.loans[0].left * p.loans[0].pokok : 0; }
function canRepayKur(s, pid) {
  const p = s?.p[pid];
  return canManage(s, pid) && !!p.loans?.length && p.money >= kurPayoff(p);
}
/** Pelunasan dipercepat paket tertua: bayar sisa pokok, sisa bunga dibebaskan. */
function doRepayKur(s) {
  const pid = curId(s);
  if (!canRepayKur(s, pid)) return false;
  const p = s.p[pid];
  const amt = kurPayoff(p);
  p.money -= amt;
  book(s, pid, 'out', 'kurPokok', amt, 'Pelunasan dipercepat');
  p.loans.shift();
  log(s, `✅ ${p.name} melunasi 1 paket KUR lebih cepat (${rupiah(amt)}), sisa bunga dibebaskan.`);
  fx(s, 'pay');
  return true;
}

function doFinishGame(s) {
  if (s.phase === 'ended') return false;
  const ranking = s.order.filter((id) => !s.p[id].bankrupt).sort((a, b) => netWorth(s, b) - netWorth(s, a));
  s.winner = ranking[0];
  s.phase = 'ended';
  s.pending = null;
  log(s, `🏁 Permainan diselesaikan host. Pemenang berdasarkan total aset: ${s.p[s.winner].name}.`);
  fx(s, 'win');
  return true;
}

function createInitialState(list) {
  const p = {};
  list.forEach(([id, pl], i) => {
    p[id] = {
      id, name: pl.name, isBot: !!pl.isBot,
      color: PLAYER_COLORS[i].hex, colorName: PLAYER_COLORS[i].name, token: PLAYER_TOKENS[i],
      money: START_MONEY, pos: 0, inAudit: false, auditTries: 0, freeCards: 0, bankrupt: false,
    };
  });
  const s = {
    v: 1,
    started: Date.now(),
    order: list.map(([id]) => id),
    p,
    props: {},
    turn: 0,
    phase: 'roll',
    dice: [1, 1],
    doubles: 0,
    extraRoll: false,
    pending: null,
    pot: 0,
    turnCount: 1,
    decks: {
      dana: { order: shuffle(CARDS.dana.map((_, i) => i)), ptr: 0 },
      bgn: { order: shuffle(CARDS.bgn.map((_, i) => i)), ptr: 0 },
    },
    log: [],
    events: [],
    winner: null,
  };
  log(s, `🎉 Musyawarah Desa dibuka! ${list.length} pengurus, modal awal ${rupiah(START_MONEY)}.`);
  log(s, `➡️ Giliran ${p[s.order[0]].name}.`);
  return s;
}

/* =====================================================================
 * SINKRONISASI STATE
 * ===================================================================== */
function postProcess(s) {
  checkWinner(s);
  if (s.phase !== 'ended' && s.p[curId(s)].bankrupt) nextTurn(s);
  if (s.log.length > 60) s.log = s.log.slice(-60);
}

/** Jalankan aksi terhadap salinan state terbaru lalu kirim ke server. */
function act(fn) {
  const cur = App.state;
  if (!cur) return false;
  const s = clone(cur);
  s.events = [];
  if (fn(s) === false) return false;
  postProcess(s);
  s.v = cur.v + 1;
  onStateIncoming(s);
  App.backend.setState(App.code, s).catch((err) => toast(`Gagal sinkron: ${err.message}`, 'err'));
  return true;
}

function onStateIncoming(s) {
  if (!s) {
    App.state = null;
    App.shown = null;
    return;
  }
  if (App.state && s.started === App.state.started && s.v <= App.state.v) return;
  App.state = s;
  if (!App.shown || App.shown.started !== s.started) {
    App.shown = s;
    App.winShownFor = s.phase === 'ended' ? s.started : null;
    App.dpos = {};
    snapPositions(s);
    renderGame();
    scheduleBot();
    return;
  }
  App.animQueue = App.animQueue
    .then(() => playTransition(s))
    .catch((err) => console.error(err))
    .then(() => scheduleBot());
}

async function playTransition(s) {
  if (!App.shown || (s.started === App.shown.started && s.v <= App.shown.v)) return;
  App.animating = true;
  renderControls();
  for (const e of s.events || []) {
    try {
      if (e.t === 'dice') await animDice(e.d);
      else if (e.t === 'move') await animMove(e.pid, e.to, e.walk);
      else if (e.t === 'card') await showCard(e);
      else if (e.t === 'sfx') sfx.play(e.name);
    } catch (err) {
      console.error(err);
    }
  }
  App.shown = s;
  snapPositions(s);
  App.animating = false;
  renderGame();
}

/* =====================================================================
 * PERAN: ADMIN / PENGENDALI BOT
 * ===================================================================== */
function sortedPlayers() {
  return Object.entries(App.players).sort((a, b) => (a[1].joinedAt || 0) - (b[1].joinedAt || 0));
}
function adminId() {
  const humans = sortedPlayers().filter(([, p]) => !p.isBot && p.online !== false);
  if (!humans.length) return App.meta?.hostId;
  const host = humans.find(([id]) => id === App.meta?.hostId);
  return host ? host[0] : humans[0][0];
}
const amAdmin = () => adminId() === App.me.id;

/** Bot sungguhan (ditambahkan di lobby), bukan pemain manusia. */
function isRealBot(id) {
  const lp = App.players[id];
  return lp ? !!lp.isBot : !!App.state?.p?.[id]?.isBot;
}
function isOnlinePid(id) {
  const lp = App.players[id];
  return !!lp && lp.online !== false;
}
/** Dimainkan otomatis oleh Bot: bot sungguhan, atau manusia yang sedang offline. */
function isAutoCtl(id) {
  return isRealBot(id) || !isOnlinePid(id);
}

function isMyTurn() {
  const s = App.state;
  return !!s && !!App.shown && App.shown.v === s.v && !App.animating
    && s.phase !== 'ended' && curId(s) === App.me.id && !isAutoCtl(App.me.id);
}

/* =====================================================================
 * BOT AI PENGURUS
 * ===================================================================== */
function scheduleBot() {
  clearTimeout(App.botTimer);
  const s = App.state;
  if (!s || s.phase === 'ended' || !App.code) return;
  const pid = curId(s);
  if (!s.p[pid] || !isAutoCtl(pid) || !amAdmin()) return;
  const v = s.v;
  // Pemain manusia yang offline diberi jeda agar putus-sambung singkat tidak langsung diambil alih Bot
  const delay = isRealBot(pid) ? 650 + Math.random() * 500 : 2500;
  App.botTimer = setTimeout(() => {
    if (!App.state || App.state.v !== v) return;
    if (App.animating) { scheduleBot(); return; }
    if (curId(App.state) !== pid || !isAutoCtl(pid)) return; // pemain sudah online lagi
    botAct();
  }, delay / SPEED);
}

function botSay(pid, kind, chance = 0.35) {
  if (!isRealBot(pid) || Math.random() > chance) return; // jangan bicara atas nama manusia
  const p = App.state.p[pid];
  App.backend.sendChat(App.code, {
    pid, name: p.name, color: p.color, text: rand(BOT_LINES[kind]), ts: Date.now(),
  }).catch(() => {});
}

function botAct() {
  const s = App.state;
  const pid = curId(s);
  const p = s.p[pid];
  if (!isAutoCtl(pid) || s.phase === 'ended') return;

  if (s.phase === 'roll') {
    if (p.inAudit) {
      if (p.freeCards > 0) return act(doUseFree);
      const lateGame = Object.keys(s.props).length > 20;
      if (!lateGame && p.money > 4_000_000) return act(doPayFine);
      if (p.auditTries === 0) botSay(pid, 'audit', 0.4);
    }
    if (p.money < 1_000_000 && canTakeKur(s, pid)) return act(doTakeKur);
    return act(doRoll);
  }

  if (s.phase === 'buy') {
    const idx = s.pending.tile;
    const t = TILES[idx];
    const completes = t.type === 'property'
      && GROUP_TILES[t.group].every((i) => i === idx || s.props[i]?.owner === pid);
    const reserve = completes ? 300_000 : (t.type === 'property' ? 2_000_000 : 2_500_000);
    if (p.money - t.price >= reserve) {
      botSay(pid, 'buy');
      return act(doBuy);
    }
    // Tambah modal lewat KUR bila pembelian ini strategis (melengkapi blok) atau belum punya pinjaman
    const loans = (p.loans || []).length;
    if (canTakeKur(s, pid) && (completes || loans === 0) && p.money + KUR_AMOUNT - t.price >= reserve) {
      return act(doTakeKur);
    }
    return act(doSkip);
  }

  if (s.phase === 'action') {
    if (canRepayKur(s, pid) && p.money - kurPayoff(p) > 7_000_000) return act(doRepayKur);
    const mine = ownedIdx(s, pid);
    const toUnmortgage = mine.find((i) => s.props[i].mortgaged && p.money - unmortgageCost(i) > 6_000_000);
    if (toUnmortgage !== undefined) return act((x) => doUnmortgage(x, toUnmortgage));

    const buildable = mine
      .filter((i) => canBuild(s, pid, i) && p.money - GROUPS[TILES[i].group].houseCost >= 3_000_000)
      .sort((a, b) => s.props[a].level - s.props[b].level || TILES[b].price - TILES[a].price);
    if (buildable.length) {
      botSay(pid, 'build', 0.2);
      return act((x) => doBuild(x, buildable[0]));
    }
    return act(doEndTurn);
  }
  return false;
}


/* =====================================================================
 * BATAS WAKTU LANGKAH (15 detik) UNTUK PEMAIN MANUSIA
 *  - Hitung mundur dimulai setelah animasi selesai di perangkat masing-masing.
 *  - 5 detik terakhir: notifikasi ke pemain.
 *  - Waktu habis: otomatis lanjut TANPA membeli (lempar dadu / lewati / akhiri giliran).
 *    Dijalankan oleh perangkat pemain itu sendiri; bila HP-nya macet/di latar,
 *    pengendali (host) mengambil alih setelah tambahan TURN_GRACE.
 *  - Setelah sekali kehabisan waktu, langkah berikutnya di giliran itu hanya
 *    diberi AFK_LIMIT agar permainan tidak tertahan lama.
 * ===================================================================== */
const TURN_LIMIT = 15000;
const AFK_LIMIT = 3000;
const TURN_GRACE = 4000;

function turnKey(s) { return `${s.started}:${s.v}`; }

function timerApplies(s) {
  if (!s || s.phase === 'ended' || !App.code || App.meta?.status !== 'playing') return false;
  const pid = curId(s);
  return !!s.p[pid] && !s.p[pid].bankrupt && !isAutoCtl(pid);
}

function tickTurnTimer() {
  const s = App.state;
  const el = $('turn-timer');
  const ready = s && App.shown && App.shown.v === s.v && !App.animating;
  if (!s || !timerApplies(s)) { App.turnTimer = null; el?.classList.add('hidden'); return; }
  if (!ready) return; // hitung mundur dimulai setelah animasi selesai
  const key = turnKey(s);
  const limit = (s.afk && s.afk === curId(s) ? AFK_LIMIT : TURN_LIMIT) / SPEED;
  if (!App.turnTimer || App.turnTimer.key !== key) App.turnTimer = { key, at: Date.now() + limit, limit, warned: false, fired: false };
  const t = App.turnTimer;
  const left = t.at - Date.now();
  const mine = curId(s) === App.me.id;

  if (el) {
    const sec = Math.max(0, Math.ceil(left / 1000));
    const pct = Math.max(0, Math.min(100, (left / t.limit) * 100));
    el.classList.remove('hidden');
    el.classList.toggle('urgent', left <= 5000 / SPEED);
    el.innerHTML = `<div class="tt-row"><span>⏱️ ${mine ? 'Sisa waktu Anda' : `Waktu ${esc(s.p[curId(s)].name)}`}</span><b>${sec} dtk</b></div>`
      + `<div class="tt-bar"><i style="width:${pct}%"></i></div>`;
  }

  if (mine && !t.warned && left <= 5000 / SPEED && t.limit > 5000 / SPEED) {
    t.warned = true;
    sfx.alarm();
    const what = s.phase === 'buy' ? 'otomatis dilewati TANPA membeli' : (s.phase === 'action' ? 'giliran otomatis diakhiri' : 'dadu otomatis dilempar');
    toast(`⏰ 5 detik lagi! Jika diabaikan, ${what}.`, 'err');
    if (navigator.vibrate) try { navigator.vibrate(200); } catch { /* abaikan */ }
  }

  if (t.fired) return;
  if ((mine && left <= 0) || (!mine && amAdmin() && left <= -TURN_GRACE / SPEED)) {
    t.fired = true;
    autoTimeoutAct(key);
  }
}

function autoTimeoutAct(key) {
  const cur = App.state;
  if (!cur || turnKey(cur) !== key) return;
  const pid = curId(cur);
  const ok = act((s) => {
    const p = s.p[pid];
    if (curId(s) !== pid || s.phase === 'ended') return false;
    const first = s.afk !== pid;
    s.afk = pid;
    if (s.phase === 'buy') {
      log(s, `⏰ Waktu ${p.name} habis — otomatis lanjut tanpa membeli.`);
      return doSkip(s);
    }
    if (s.phase === 'action') {
      if (first) log(s, `⏰ Waktu ${p.name} habis — giliran otomatis diakhiri.`);
      return doEndTurn(s);
    }
    if (s.phase === 'roll') {
      if (first) log(s, `⏰ Waktu ${p.name} habis — dadu otomatis dilempar.`);
      return doRoll(s);
    }
    return false;
  });
  if (ok && pid === App.me.id) toast('⏰ Waktu habis! Permainan dilanjutkan otomatis (tanpa membeli).', 'err');
}

/* =====================================================================
 * PAPAN & ANIMASI
 * ===================================================================== */
function gridPos(i) {
  if (i <= 10) return [11, 11 - i];
  if (i <= 20) return [11 - (i - 10), 1];
  if (i <= 30) return [1, 1 + (i - 20)];
  return [1 + (i - 30), 11];
}
function sideOf(i) {
  if (i % 10 === 0) return 'corner';
  if (i < 10) return 'bottom';
  if (i < 20) return 'left';
  if (i < 30) return 'top';
  return 'right';
}

function buildBoard() {
  const board = $('board');
  board.innerHTML = '';
  TILES.forEach((t, i) => {
    const [row, col] = gridPos(i);
    const side = sideOf(i);
    const el = document.createElement('div');
    el.className = `tile ${side === 'corner' ? 'corner' : `side-${side}`} type-${t.type}`;
    el.id = `tile-${i}`;
    el.style.gridRow = row;
    el.style.gridColumn = col;
    el.title = t.name;

    if (side === 'corner') {
      const sub = t.type === 'go' ? `+${shortMoney(GO_SALARY)}` : t.type === 'audit' ? 'Inspektorat / BPK' : t.type === 'bazar' ? 'Kas Bazar' : 'ke Audit';
      el.innerHTML = `<div class="t-corner"><div class="t-icon">${t.icon}</div><div class="t-name">${esc(t.short)}</div><div class="t-sub">${sub}</div></div><div class="t-tokens"></div>`;
    } else {
      const band = t.type === 'property' ? `<div class="t-band" style="background:${GROUPS[t.group].color}"></div>` : '';
      const price = t.price ? `<div class="t-price">${shortMoney(t.price)}</div>`
        : t.amount ? `<div class="t-price">-${shortMoney(t.amount)}</div>` : '';
      el.innerHTML = `${band}<div class="t-body"><div class="t-icon">${t.icon}</div><div class="t-name">${esc(t.short)}</div>${price}</div><div class="t-tokens"></div>`;
    }
    el.addEventListener('click', () => openTileModal(i));
    board.appendChild(el);
  });

  const center = document.createElement('div');
  center.className = 'board-center';
  center.innerHTML = `
    <div class="center-flag"></div>
    <div>
      <div class="center-title">MONOPOLI DESA<br>MERAH PUTIH</div>
      <div class="center-sub">Sinergi KDMP &amp; MBG 🍚🥛</div>
    </div>
    <div id="turn-banner" class="turn-banner">Menunggu…</div>
    <div class="dice-row"><div id="die-1" class="die"></div><div id="die-2" class="die"></div></div>
    <div id="pot-info" class="pot-info">🎪 Kas Bazar: Rp 0</div>
    <div id="center-log" class="center-log"></div>`;
  board.appendChild(center);
  setDie($('die-1'), 1);
  setDie($('die-2'), 1);
}

const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function setDie(el, n) {
  el.innerHTML = Array.from({ length: 9 }, (_, k) => `<span class="${PIPS[n].includes(k) ? 'pip' : ''}"></span>`).join('');
}

async function animDice(d) {
  const d1 = $('die-1');
  const d2 = $('die-2');
  sfx.dice();
  d1.classList.add('rolling');
  d2.classList.add('rolling');
  const end = Date.now() + 700 / SPEED;
  while (Date.now() < end && !document.hidden) {
    setDie(d1, 1 + Math.floor(Math.random() * 6));
    setDie(d2, 1 + Math.floor(Math.random() * 6));
    await sleep(75);
  }
  d1.classList.remove('rolling');
  d2.classList.remove('rolling');
  setDie(d1, d[0]);
  setDie(d2, d[1]);
  await wait(250);
}

function tokenEl(pid) {
  let el = document.getElementById(`tok-${pid}`);
  if (!el) {
    const p = (App.state || App.shown).p[pid];
    el = document.createElement('div');
    el.id = `tok-${pid}`;
    el.className = `token${pid === App.me.id ? ' me' : ''}`;
    el.style.setProperty('--c', p.color);
    el.textContent = p.token;
    el.title = p.name;
  }
  return el;
}
function placeToken(pid, idx, hop = false) {
  const el = tokenEl(pid);
  const slot = document.querySelector(`#tile-${idx} .t-tokens`);
  if (slot && el.parentElement !== slot) slot.appendChild(el);
  if (hop) {
    el.classList.remove('hop');
    void el.offsetWidth;
    el.classList.add('hop');
  }
  App.dpos[pid] = idx;
}
function snapPositions(s) {
  document.querySelectorAll('.token').forEach((el) => {
    const pid = el.id.slice(4);
    if (!s.p[pid]) el.remove();
  });
  s.order.forEach((pid) => {
    const p = s.p[pid];
    const el = tokenEl(pid);
    el.style.display = p.bankrupt ? 'none' : '';
    placeToken(pid, p.pos);
  });
}
async function animMove(pid, to, walk) {
  const from = App.dpos[pid] ?? to;
  if (!walk || document.hidden) {
    await wait(120);
    placeToken(pid, to, true);
    await wait(260);
    return;
  }
  const steps = (to - from + 40) % 40;
  const delay = steps > 10 ? 110 : 165;
  let cur = from;
  for (let k = 0; k < steps; k++) {
    cur = (cur + 1) % 40;
    placeToken(pid, cur, true);
    sfx.step();
    await wait(delay);
  }
  await wait(150);
}

function showCard(e) {
  const info = DECK_INFO[e.deck];
  $('card-face').style.setProperty('--deck', info.color);
  $('card-icon').textContent = info.icon;
  $('card-title').textContent = info.title;
  $('card-text').textContent = e.text;
  $('card-player').textContent = `Kartu untuk ${e.name}`;
  const modal = $('modal-card');
  modal.classList.remove('hidden');
  const face = $('card-face');
  face.style.animation = 'none';
  void face.offsetWidth;
  face.style.animation = '';
  sfx.card();
  return new Promise((resolve) => {
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      modal.classList.add('hidden');
      modal.removeEventListener('click', close);
      resolve();
    };
    modal.addEventListener('click', close);
    wait(2800).then(close);
  });
}

/* =====================================================================
 * RENDER UI PERMAINAN
 * ===================================================================== */
function renderGame() {
  const s = App.shown;
  if (!s) return;
  renderBoardState(s);
  renderCenter(s);
  renderPlayers(s);
  renderControls();
  renderAssets(s);
  renderLog(s);
  if (App.modalTile !== null && !$('modal-tile').classList.contains('hidden')) renderTileModal();
  if (App.finPid && !$('modal-fin').classList.contains('hidden')) renderFinModal();
  $('btn-finish').classList.toggle('hidden', !(amAdmin() && s.phase !== 'ended'));
  if (s.phase === 'ended' && App.winShownFor !== s.started) {
    App.winShownFor = s.started;
    openWinModal(s);
  }
}

function renderBoardState(s) {
  const cid = curId(s);
  TILES.forEach((t, i) => {
    const el = $(`tile-${i}`);
    if (!el) return;
    const pr = s.props[i];
    el.classList.toggle('owned', !!pr);
    el.classList.toggle('mortgaged', !!pr?.mortgaged);
    el.classList.toggle('current', s.phase !== 'ended' && s.p[cid] && s.p[cid].pos === i && !App.animating);
    if (pr) el.style.setProperty('--owner', s.p[pr.owner].color);
    else el.style.removeProperty('--owner');
    const band = el.querySelector('.t-band');
    if (band) {
      const lv = pr?.level || 0;
      band.innerHTML = lv === 5 ? '<span class="b-top">SPPG</span>'
        : Array.from({ length: lv }, () => '<span class="b-unit"></span>').join('');
    }
  });
}

function renderCenter(s) {
  const cp = s.p[curId(s)];
  const banner = $('turn-banner');
  if (s.phase === 'ended') {
    banner.textContent = `🏆 ${s.winner ? s.p[s.winner].name : '-'} menang!`;
    banner.style.setProperty('--c', '#f59e0b');
  } else {
    banner.textContent = `${cp.token} Giliran ${cp.name}${cp.id === App.me.id ? ' (Anda)' : ''}`;
    banner.style.setProperty('--c', cp.color);
  }
  if (!App.animating && s.dice) { setDie($('die-1'), s.dice[0]); setDie($('die-2'), s.dice[1]); }
  $('pot-info').textContent = `🎪 Kas Bazar: ${rupiah(s.pot)}`;
  $('center-log').innerHTML = s.log.slice(-3).map((l) => `<div>${esc(l.text)}</div>`).join('');
}

function renderPlayers(s) {
  const cid = curId(s);
  $('players-list').innerHTML = s.order.map((id) => {
    const p = s.p[id];
    const lp = App.players[id];
    const realBot = isRealBot(id);
    const offline = !realBot && !isOnlinePid(id);
    const badges = [
      id === App.me.id ? '<span class="badge badge-me">Anda</span>' : '',
      realBot ? '<span class="badge badge-bot">BOT</span>' : '',
      id === adminId() ? '<span class="badge badge-host">👑 Host</span>' : '',
      p.inAudit ? `<span class="badge badge-audit">🔍 Audit ${p.auditTries}/${MAX_AUDIT_TRIES}</span>` : '',
      p.bankrupt ? '<span class="badge badge-out">Bangkrut</span>' : '',
      offline && !p.bankrupt ? '<span class="badge badge-off">Offline · 🤖 dimainkan Bot</span>' : '',
      p.freeCards ? `<span class="badge badge-host">🎫×${p.freeCards}</span>` : '',
    ].join(' ');
    const count = ownedIdx(s, id).length;
    const debt = kurDebt(p);
    const extra = `<div class="pfin">${debt ? `<span class="badge badge-kur">🏛️ KUR ${shortMoney(debt)}</span>` : ''}`
      + `<button class="pbtn" data-act="fin" data-pid="${esc(id)}">📊 Laporan Keuangan</button></div>`;
    return `<div class="pcard ${id === cid && s.phase !== 'ended' ? 'active' : ''} ${p.bankrupt ? 'bankrupt' : ''}" style="--c:${safeColor(p.color)}">
      <div class="ptoken">${p.token}</div>
      <div class="min-w-0 flex-1">
        <div class="pname">${esc(p.name)}</div>
        <div>${badges}</div>
        <div class="pmeta">${count} aset · total ${shortMoney(netWorth(s, id))}</div>
        ${extra}
      </div>
      <div class="pmoney" title="${rupiah(p.money)}">${shortMoney(p.money)}</div>
    </div>`;
  }).join('');
}

function renderControls() {
  const s = App.shown;
  const box = $('actions');
  const status = $('turn-status');
  const panel = document.querySelector('.action-panel');
  if (!s || !box) return;
  const pid = curId(s);
  const cp = s.p[pid];
  const mine = pid === App.me.id && !isAutoCtl(pid);
  const ready = isMyTurn();
  panel.classList.toggle('my-turn', mine && s.phase !== 'ended');

  if (s.phase === 'ended') {
    status.innerHTML = `🏆 Permainan selesai — ${esc(s.winner ? s.p[s.winner].name : '-')} menang!`;
    box.innerHTML = `<button class="btn btn-gold btn-sm" data-act="showwin">Lihat Hasil</button>`;
    return;
  }

  const me = s.p[App.me.id];
  if (!mine) {
    const who = isRealBot(pid) ? ' (Bot)' : (!isOnlinePid(pid) ? ' (offline — dimainkan Bot)' : '');
    let sub = me && !me.bankrupt ? 'Klik petak untuk melihat detail aset.' : 'Anda sedang menonton.';
    if (pid === App.me.id) sub = 'Koneksi Anda sempat terputus — Bot bermain sementara. Kendali kembali otomatis saat tersambung.';
    status.innerHTML = `⏳ Menunggu <span style="color:${safeColor(cp.color)}">${esc(cp.name)}</span>${who}…`
      + `<small>${sub}</small>`;
    box.innerHTML = '';
    return;
  }

  const dis = ready ? '' : 'disabled';
  let html = '';
  let hint = '';
  if (s.phase === 'roll') {
    if (cp.inAudit) {
      hint = `Anda di ruang Audit (percobaan ${cp.auditTries}/${MAX_AUDIT_TRIES}). Bayar denda, pakai kartu, atau cari dadu kembar.`;
      html += `<button class="btn btn-red" data-act="roll" ${dis}>🎲 Lempar (cari kembar)</button>`;
      html += `<button class="btn btn-gold btn-sm" data-act="fine" ${ready && cp.money >= AUDIT_FINE ? '' : 'disabled'}>🧾 Bayar Denda ${shortMoney(AUDIT_FINE)}</button>`;
      if (cp.freeCards > 0) html += `<button class="btn btn-green btn-sm" data-act="free" ${dis}>🎫 Kartu Bebas Audit</button>`;
    } else {
      hint = s.extraRoll ? 'Dadu kembar! Lempar sekali lagi.' : 'Lempar dadu untuk menjalankan pion. Anda juga bisa mengelola aset dulu.';
      html += `<button class="btn btn-red" data-act="roll" ${dis}>🎲 Lempar Dadu</button>`;
    }
  } else if (s.phase === 'buy' && s.pending) {
    const t = TILES[s.pending.tile];
    const afford = cp.money >= t.price;
    hint = afford ? 'Investasi pada unit usaha ini?' : 'Dana koperasi tidak cukup untuk membeli.';
    html += `<div class="buy-box"><b>${t.icon} ${esc(t.name)}</b><br>Harga ${rupiah(t.price)} · Dana Anda ${rupiah(cp.money)}</div>`;
    html += `<button class="btn btn-green" data-act="buy" ${ready && afford ? '' : 'disabled'}>✅ Beli ${shortMoney(t.price)}</button>`;
    if (!afford && canTakeKur(s, pid)) hint = 'Dana kurang — ajukan Pinjaman KUR untuk tambah modal, lalu beli.';
    html += `<button class="btn btn-ghost" data-act="skip" ${dis}>Lewati</button>`;
    html += `<button class="btn btn-ghost btn-sm" data-act="info" data-idx="${s.pending.tile}">ℹ️ Detail</button>`;
  } else if (s.phase === 'action') {
    hint = 'Bangun unit di blok lengkap Anda (klik petak), lalu akhiri giliran.';
    html += `<button class="btn btn-red" data-act="end" ${dis}>✔️ Akhiri Giliran</button>`;
  }
  if (canTakeKur(s, pid)) {
    html += `<button class="btn btn-gold btn-sm" data-act="kur" ${dis} title="Angsuran ${rupiah(KUR_POKOK + KUR_BUNGA)} × ${KUR_TENOR} tiap lewat MULAI (bunga ${KUR_RATE * 100}%)">🏛️ Pinjam KUR ${shortMoney(KUR_AMOUNT)}</button>`;
  }
  if (cp.loans?.length && (s.phase === 'roll' || s.phase === 'action')) {
    html += `<button class="btn btn-ghost btn-sm" data-act="kurpay" ${ready && canRepayKur(s, pid) ? '' : 'disabled'}>✅ Lunasi KUR ${shortMoney(kurPayoff(cp))}</button>`;
  }
  status.innerHTML = `🎯 Giliran Anda!<small>${hint}</small>`;
  box.innerHTML = html;
}

/* ---------- Laporan keuangan ---------- */
const sumVals = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);

function openFinModal(pid) {
  if (!App.shown?.p[pid]) return;
  App.finPid = pid;
  renderFinModal();
  $('modal-fin').classList.remove('hidden');
}

function renderFinModal() {
  const s = App.shown;
  const pid = App.finPid;
  if (!s?.p[pid]) return;
  const p = s.p[pid];
  const f = finOf(clone(p));
  const tin = sumVals(f.in);
  const tout = sumVals(f.out);
  const net = tin - tout;
  const debt = kurDebt(p);
  // Laba usaha: tanpa pencairan/pokok KUR dan tanpa jual-beli aset (bersifat modal)
  const opIn = tin - (f.in.kur || 0) - (f.in.jual || 0) - (f.in.gadai || 0);
  const opOut = tout - (f.out.kurPokok || 0) - (f.out.invest || 0) - (f.out.bangun || 0) - (f.out.tebus || 0);
  const rows = (dir) => {
    const entries = Object.entries(FIN_CATS[dir]).filter(([k]) => f[dir][k]);
    if (!entries.length) return '<tr><td colspan="2" class="muted">Belum ada transaksi</td></tr>';
    return entries.sort((a, b) => f[dir][b[0]] - f[dir][a[0]])
      .map(([k, label]) => `<tr><td>${label}</td><td class="num ${dir === 'in' ? 'pos' : 'neg'}">${rupiah(f[dir][k])}</td></tr>`).join('');
  };
  const tabs = s.order.map((id) => `<button class="fin-tab ${id === pid ? 'on' : ''}" data-act="fin" data-pid="${esc(id)}" style="--c:${safeColor(s.p[id].color)}">${s.p[id].token} ${esc(s.p[id].name)}</button>`).join('');
  const loans = (p.loans || []).map((l, i) => `<tr><td>Paket ${i + 1} · sisa ${l.left}/${l.tenor} angsuran</td>`
    + `<td class="num">${rupiah(l.left * l.pokok)} <small class="muted">(+bunga ${rupiah(l.left * l.bunga)})</small></td></tr>`).join('');
  const tx = [...f.tx].reverse().map((t) => {
    const label = FIN_CATS[t.d][t.c] || t.c;
    return `<li><span class="muted">#${t.n}</span> ${label}${t.k ? ` <small class="muted">· ${esc(t.k)}</small>` : ''}<b class="${t.d === 'in' ? 'pos' : 'neg'}">${t.d === 'in' ? '+' : '−'}${shortMoney(t.a)}</b></li>`;
  }).join('') || '<li class="muted">Belum ada transaksi.</li>';

  $('fin-modal-body').innerHTML = `
    <h2 class="text-xl font-extrabold text-merah-800 pr-8">📊 Laporan Keuangan Koperasi</h2>
    <div class="fin-tabs">${tabs}</div>
    <div class="fin-cards">
      <div><small>Modal awal</small><b>${rupiah(START_MONEY)}</b></div>
      <div><small>Kas saat ini</small><b>${rupiah(p.money)}</b></div>
      <div><small>Total pemasukan</small><b class="pos">${rupiah(tin)}</b></div>
      <div><small>Total pengeluaran</small><b class="neg">${rupiah(tout)}</b></div>
      <div><small>Arus kas bersih</small><b class="${net >= 0 ? 'pos' : 'neg'}">${net >= 0 ? '+' : '−'}${rupiah(Math.abs(net))}</b></div>
      <div><small>Laba/rugi usaha</small><b class="${opIn - opOut >= 0 ? 'pos' : 'neg'}">${opIn - opOut >= 0 ? '+' : '−'}${rupiah(Math.abs(opIn - opOut))}</b></div>
      <div><small>Total aset bersih</small><b>${rupiah(netWorth(s, pid))}</b></div>
    </div>
    <h3 class="fin-h">📈 Pemasukan</h3>
    <table class="fin-table">${rows('in')}<tr class="tot"><td>Jumlah</td><td class="num pos">${rupiah(tin)}</td></tr></table>
    <h3 class="fin-h">📉 Pengeluaran</h3>
    <table class="fin-table">${rows('out')}<tr class="tot"><td>Jumlah</td><td class="num neg">${rupiah(tout)}</td></tr></table>
    <h3 class="fin-h">🏛️ Pinjaman KUR</h3>
    <table class="fin-table">${loans || '<tr><td colspan="2" class="muted">Tidak ada pinjaman berjalan.</td></tr>'}
      ${debt ? `<tr class="tot"><td>Sisa pokok</td><td class="num neg">${rupiah(debt)}</td></tr>` : ''}</table>
    <p class="fin-note">Plafon ${rupiah(KUR_AMOUNT)}/paket, maks. ${KUR_MAX} paket. Angsuran ${rupiah(KUR_POKOK + KUR_BUNGA)}
      (pokok ${rupiah(KUR_POKOK)} + bunga ${rupiah(KUR_BUNGA)}) dipotong otomatis tiap lewat MULAI, ${KUR_TENOR}× angsuran.
      Lunasi lebih cepat = bayar sisa pokok saja. Sisa pokok mengurangi total aset bersih.</p>
    <h3 class="fin-h">🧾 Transaksi terakhir</h3>
    <ol class="fin-tx">${tx}</ol>`;
}

function renderAssets(s) {
  const box = $('my-assets');
  const me = s.p[App.me.id];
  if (!me) { box.innerHTML = '<p class="text-sm text-slate-500">Anda menonton permainan ini.</p>'; return; }
  const list = ownedIdx(s, App.me.id).sort((a, b) => a - b);
  const f = finOf(clone(me));
  const tin = sumVals(f.in);
  const tout = sumVals(f.out);
  const summary = `<button class="fin-mini" data-act="fin" data-pid="${esc(App.me.id)}">`
    + `<span>📈 Masuk <b class="pos">${shortMoney(tin)}</b></span><span>📉 Keluar <b class="neg">${shortMoney(tout)}</b></span>`
    + `${kurDebt(me) ? `<span>🏛️ Utang KUR <b class="neg">${shortMoney(kurDebt(me))}</b></span>` : ''}<span class="lnk">📊 Laporan ›</span></button>`;
  if (!list.length) {
    box.innerHTML = summary + '<p class="text-sm text-slate-500">Belum ada unit usaha. Beli aset saat singgah di petak kosong!</p>';
    return;
  }
  box.innerHTML = summary + list.map((i) => {
    const t = TILES[i];
    const pr = s.props[i];
    const color = t.type === 'property' ? GROUPS[t.group].color : t.type === 'distribution' ? '#f59e0b' : '#0ea5e9';
    const lv = pr.level ? (pr.level === 5 ? ' 🏭' : ` ${'▮'.repeat(pr.level)}`) : '';
    return `<button class="asset-chip ${pr.mortgaged ? 'mort' : ''}" data-act="info" data-idx="${i}"><span class="dot" style="background:${color}"></span>${esc(t.short)}${lv}</button>`;
  }).join('') + (me.freeCards ? `<span class="asset-chip">🎫 Bebas Audit ×${me.freeCards}</span>` : '');
}

function renderLog(s) {
  $('log-list').innerHTML = [...s.log].reverse().map((l) => `<li>${esc(l.text)}</li>`).join('');
}

/* ---------- Modal detail petak ---------- */
function openTileModal(i) {
  App.modalTile = i;
  renderTileModal();
  $('modal-tile').classList.remove('hidden');
  sfx.click();
}
function renderTileModal() {
  const i = App.modalTile;
  if (i === null) return;
  const t = TILES[i];
  const s = App.shown;
  const pr = s?.props?.[i];
  const headColor = t.type === 'property' ? GROUPS[t.group].color
    : t.type === 'distribution' ? '#d97706' : t.type === 'infra' ? '#0284c7'
      : t.type === 'danadesa' ? '#15803d' : '#b91c1c';
  const sub = t.type === 'property' ? GROUPS[t.group].label
    : t.type === 'distribution' ? 'Rantai Distribusi MBG' : t.type === 'infra' ? 'Infrastruktur Koperasi' : 'Petak Khusus';

  let rows = '';
  if (t.type === 'property') {
    const lv = pr?.level ?? -1;
    const hc = GROUPS[t.group].houseCost;
    const labels = ['Bagi hasil dasar', `1 ${UNIT_NAME}`, `2 ${UNIT_NAME}`, `3 ${UNIT_NAME}`, `4 ${UNIT_NAME}`, TOP_UNIT_NAME];
    rows = labels.map((lbl, k) => `<tr class="${pr && lv === k ? 'hl' : ''}"><td>${lbl}</td><td>${rupiah(t.rent[k])}</td></tr>`).join('');
    rows = `<tr><td>Harga aset</td><td>${rupiah(t.price)}</td></tr>${rows}`
      + `<tr><td>Blok lengkap (tanpa unit)</td><td>${rupiah(t.rent[0] * 2)}</td></tr>`
      + `<tr><td>Biaya bangun per unit</td><td>${rupiah(hc)}</td></tr>`
      + `<tr><td>Nilai gadai</td><td>${rupiah(t.mortgage)}</td></tr>`;
  } else if (t.type === 'distribution') {
    rows = `<tr><td>Harga aset</td><td>${rupiah(t.price)}</td></tr>`
      + DIST_RENT.map((r, k) => `<tr><td>Menguasai ${k + 1} titik</td><td>${rupiah(r)}</td></tr>`).join('')
      + `<tr><td>Nilai gadai</td><td>${rupiah(t.mortgage)}</td></tr>`;
  } else if (t.type === 'infra') {
    rows = `<tr><td>Harga aset</td><td>${rupiah(t.price)}</td></tr>`
      + `<tr><td>Menguasai 1 infrastruktur</td><td>dadu × ${shortMoney(INFRA_MULT[0])}</td></tr>`
      + `<tr><td>Menguasai 2 infrastruktur</td><td>dadu × ${shortMoney(INFRA_MULT[1])}</td></tr>`
      + `<tr><td>Nilai gadai</td><td>${rupiah(t.mortgage)}</td></tr>`;
  }

  let ownerLine = '';
  if (BUYABLE.has(t.type)) {
    if (pr && s) {
      const o = s.p[pr.owner];
      ownerLine = `<p class="mt-3 text-sm">Pemilik: <b style="color:${safeColor(o.color)}">${o.token} ${esc(o.name)}</b>${pr.mortgaged ? ' · <b class="text-slate-500">DIGADAIKAN</b>' : ''}`
        + `${t.type === 'property' && pr.level ? ` · ${pr.level === 5 ? TOP_UNIT_NAME : `${pr.level} ${UNIT_NAME}`}` : ''}</p>`;
      if (!pr.mortgaged) ownerLine += `<p class="text-sm text-slate-600">Bagi hasil saat ini: <b>${t.type === 'infra' ? `dadu × ${shortMoney(INFRA_MULT[countOwned(s, pr.owner, INFRA_TILES) - 1])}` : rupiah(rentFor(s, i, 7))}</b></p>`;
    } else {
      ownerLine = '<p class="mt-3 text-sm text-slate-500">Belum dimiliki siapa pun.</p>';
    }
  } else if (t.type === 'bazar' && s) {
    ownerLine = `<p class="mt-3 text-sm">Kas saat ini: <b>${rupiah(s.pot)}</b></p>`;
  }

  let manage = '';
  if (s && pr && pr.owner === App.me.id) {
    const ok = isMyTurn() && canManage(App.state, App.me.id);
    const st = App.state;
    const btns = [];
    if (t.type === 'property') {
      const hc = GROUPS[t.group].houseCost;
      const nextLabel = pr.level >= 4 ? `🏭 Upgrade ${TOP_UNIT_NAME}` : `🏗️ Bangun ${UNIT_NAME}`;
      btns.push(`<button class="btn btn-green btn-sm" data-act="build" data-idx="${i}" ${ok && canBuild(st, App.me.id, i) ? '' : 'disabled'}>${nextLabel} (${shortMoney(hc)})</button>`);
      btns.push(`<button class="btn btn-ghost btn-sm" data-act="sell" data-idx="${i}" ${ok && canSell(st, App.me.id, i) ? '' : 'disabled'}>🔻 Jual Unit (+${shortMoney(hc / 2)})</button>`);
    }
    if (pr.mortgaged) {
      btns.push(`<button class="btn btn-gold btn-sm" data-act="unmortgage" data-idx="${i}" ${ok && canUnmortgage(st, App.me.id, i) ? '' : 'disabled'}>🔓 Tebus (${shortMoney(unmortgageCost(i))})</button>`);
    } else {
      btns.push(`<button class="btn btn-ghost btn-sm" data-act="mortgage" data-idx="${i}" ${ok && canMortgage(st, App.me.id, i) ? '' : 'disabled'}>🏦 Gadaikan (+${shortMoney(t.mortgage)})</button>`);
    }
    const why = !ok ? '<p class="text-xs text-slate-500 mt-2">Pengelolaan aset hanya bisa dilakukan saat giliran Anda (sebelum melempar dadu atau sebelum mengakhiri giliran).</p>'
      : (t.type === 'property' && !ownsGroup(st, App.me.id, t.group) ? '<p class="text-xs text-slate-500 mt-2">Kuasai seluruh blok warna untuk membangun unit.</p>' : '');
    manage = `<div class="mt-4 flex flex-wrap gap-2">${btns.join('')}</div>${why}`;
  }

  $('tile-modal-body').innerHTML = `
    <div class="tm-head" style="background:${headColor}">
      <p>${sub}</p>
      <h3>${t.icon} ${esc(t.name)}</h3>
    </div>
    <p class="text-sm text-slate-600">${esc(t.desc || '')}</p>
    ${rows ? `<table class="tm-table mt-3"><tbody>${rows}</tbody></table>` : ''}
    ${ownerLine}
    ${manage}`;
}
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'modal-tile') App.modalTile = null;
}

/* ---------- Modal pemenang ---------- */
function openWinModal(s) {
  const ranking = [...s.order].sort((a, b) => {
    if (a === s.winner) return -1;
    if (b === s.winner) return 1;
    return netWorth(s, b) - netWorth(s, a);
  });
  $('win-name').innerHTML = s.winner
    ? `${s.p[s.winner].token} <span style="color:${safeColor(s.p[s.winner].color)}">${esc(s.p[s.winner].name)}</span>`
    : '-';
  $('win-rank').innerHTML = ranking.map((id, k) => {
    const p = s.p[id];
    return `<li class="flex justify-between gap-2 p-2 rounded-lg ${k === 0 ? 'bg-amber-50' : 'bg-slate-50'}"><span>${k + 1}. ${p.token} ${esc(p.name)}${p.bankrupt ? ' (bangkrut)' : ''}</span><b>${rupiah(netWorth(s, id))}</b></li>`;
  }).join('');
  $('btn-play-again').classList.toggle('hidden', !amAdmin());
  $('modal-win').classList.remove('hidden');
  floatEmoji('🏆', '');
  floatEmoji('🇮🇩', '');
}

/* =====================================================================
 * LOBBY & ROOM
 * ===================================================================== */
function showScreen(name) {
  ['home', 'room', 'game'].forEach((n) => $(`screen-${n}`).classList.toggle('hidden', n !== name));
}

function readName() {
  const name = $('player-name').value.trim().replace(/\s+/g, ' ').slice(0, 18);
  if (!name) {
    toast('Isi nama pengurus terlebih dahulu', 'err');
    $('player-name').focus();
    return null;
  }
  localStorage.setItem('kdmp_name', name);
  App.me.name = name;
  return name;
}

async function withBusy(btn, fn) {
  if (App.busy) return;
  App.busy = true;
  if (btn) btn.disabled = true;
  try { await fn(); } catch (err) {
    console.error(err);
    toast(`Terjadi kesalahan: ${err.message || err}`, 'err');
  } finally {
    App.busy = false;
    if (btn) btn.disabled = false;
  }
}

async function onCreateRoom() {
  const name = readName();
  if (!name) return;
  await withBusy($('btn-create'), async () => {
    let code = genCode();
    const meta = { hostId: App.me.id, status: 'lobby', createdAt: Date.now() };
    if (App.backend.mode === 'relay') {
      // Server perantara: createRoom menolak kode yang masih dipakai → coba kode lain
      for (let i = 0; ; i++) {
        try { await App.backend.createRoom(code, meta); break; } catch (err) { if (i >= 4) throw err; code = genCode(); }
      }
    } else {
      for (let i = 0; i < 8 && (await App.backend.getMeta(code)); i++) code = genCode();
      await App.backend.createRoom(code, meta);
    }
    await App.backend.putPlayer(code, App.me.id, { name, isBot: false, online: true, joinedAt: Date.now() });
    sfx.invest();
    await enterRoom(code);
  });
}

async function onJoinRoom() {
  const name = readName();
  if (!name) return;
  const code = $('join-code').value.trim().toUpperCase();
  if (!/^[A-Z]{4,6}$/.test(code)) { toast('Kode room harus 4–6 huruf', 'err'); return; }
  await withBusy($('btn-join'), async () => {
    const meta = await App.backend.getMeta(code);
    if (!meta || meta.status === 'closed') { toast(App.backend.notFoundHint?.() || 'Room tidak ditemukan', 'err'); return; }
    const players = await App.backend.getPlayers(code);
    if (players[App.me.id]) { await enterRoom(code); return; }
    if (meta.status !== 'lobby') {
      // Kembali ke permainan yang sedang berjalan (mis. HP/tab sempat tertutup): ambil slot dengan nama yang sama
      const key = name.trim().toLowerCase();
      const slot = Object.entries(players).find(([, p]) => !p.isBot && (p.name || '').trim().toLowerCase() === key);
      if (!slot) { toast('Permainan sudah dimulai. Untuk kembali, pakai nama yang sama seperti sebelumnya.', 'err'); return; }
      if (slot[1].online !== false && !confirm(`"${slot[1].name}" masih tercatat online. Lanjutkan sebagai pemain ini?`)) return;
      App.me.id = slot[0];
      sessionStorage.setItem('kdmp_pid', slot[0]);
      toast(`Selamat datang kembali, ${slot[1].name}! Kendali pion dikembalikan ke Anda.`, 'ok');
      await enterRoom(code);
      return;
    }
    if (Object.keys(players).length >= MAX_PLAYERS) { toast('Room penuh (maks. 4 pengurus)', 'err'); return; }
    await App.backend.putPlayer(code, App.me.id, { name, isBot: false, online: true, joinedAt: Date.now() });
    sfx.coin();
    await enterRoom(code);
  });
}

function unsubscribeAll() {
  App.unsubs.forEach((fn) => { try { fn(); } catch { /* abaikan */ } });
  App.unsubs = [];
  clearTimeout(App.botTimer);
}

async function enterRoom(code) {
  unsubscribeAll();
  App.code = code;
  App.meta = null;
  App.players = {};
  App.state = null;
  App.shown = null;
  App.animQueue = Promise.resolve();
  App.animating = false;
  App.joinTs = Date.now();
  App.chatSeen = new Set();
  App.winShownFor = null;
  document.querySelectorAll('.chat-list').forEach((l) => { l.innerHTML = ''; });
  document.querySelectorAll('.token').forEach((el) => el.remove());
  sessionStorage.setItem('kdmp_room', code);
  history.replaceState(null, '', `${location.pathname}?room=${code}${SPEED > 1 ? `&speed=${SPEED}` : ''}`);
  $('room-code').textContent = code;
  $('game-room-code').textContent = code;
  addSystemChat(`Anda masuk ke room ${code}.`);

  App.unsubs.push(App.backend.setupPresence(code, App.me.id));
  App.unsubs.push(App.backend.onMeta(code, onMeta));
  App.unsubs.push(App.backend.onPlayers(code, onPlayers));
  App.unsubs.push(App.backend.onState(code, onStateIncoming));
  App.unsubs.push(App.backend.onChat(code, onChatMsg));
  App.unsubs.push(App.backend.onReaction(code, onReactionMsg));
}

function exitToHome(message) {
  unsubscribeAll();
  App.code = null;
  App.meta = null;
  App.players = {};
  App.state = null;
  App.shown = null;
  sessionStorage.removeItem('kdmp_room');
  history.replaceState(null, '', location.pathname);
  ['modal-win', 'modal-tile', 'modal-card', 'modal-setup', 'modal-fin'].forEach((id) => $(id).classList.add('hidden'));
  showScreen('home');
  if (message) toast(message);
}

function onMeta(meta) {
  App.meta = meta;
  if (!meta || meta.status === 'closed') {
    exitToHome('Room telah ditutup oleh host.');
    return;
  }
  if (meta.status === 'lobby') {
    $('modal-win').classList.add('hidden');
    App.state = null;
    App.shown = null;
    showScreen('room');
    renderLobby();
  } else {
    showScreen('game');
    if (App.shown) renderGame();
    else $('turn-status').textContent = 'Memuat permainan…';
  }
}

function onPlayers(players) {
  App.players = players || {};
  if (App.meta?.status === 'lobby' && !App.players[App.me.id]) {
    exitToHome('Anda keluar / dikeluarkan dari room.');
    return;
  }
  renderLobby();
  if (App.shown) {
    renderPlayers(App.shown);
    $('btn-finish').classList.toggle('hidden', !(amAdmin() && App.shown.phase !== 'ended'));
  }
  scheduleBot();
}

function renderLobby() {
  if (!App.code || !App.meta) return;
  const list = sortedPlayers();
  const admin = amAdmin();
  const items = list.map(([id, p], i) => {
    const badges = [
      id === App.me.id ? '<span class="badge badge-me">Anda</span>' : '',
      id === adminId() ? '<span class="badge badge-host">👑 Host</span>' : '',
      p.isBot ? '<span class="badge badge-bot">BOT</span>' : '',
      !p.isBot && p.online === false ? '<span class="badge badge-off">Offline</span>' : '',
    ].join(' ');
    const kick = admin && id !== App.me.id
      ? `<button class="kick-btn" data-act="kick" data-pid="${esc(id)}" title="Keluarkan">✕</button>` : '';
    return `<li class="lobby-item"><div class="lobby-token" style="--c:${PLAYER_COLORS[i].hex}">${PLAYER_TOKENS[i]}</div>
      <div class="min-w-0"><div class="font-bold truncate">${esc(p.name)}</div><div>${badges}</div></div>${kick}</li>`;
  });
  for (let k = list.length; k < MAX_PLAYERS; k++) items.push('<li class="lobby-item empty">Slot kosong</li>');
  $('lobby-players').innerHTML = items.join('');
  $('lobby-count').textContent = `${list.length}/${MAX_PLAYERS}`;
  $('btn-add-bot').classList.toggle('hidden', !admin);
  $('btn-add-bot').disabled = list.length >= MAX_PLAYERS;
  $('btn-start').classList.toggle('hidden', !admin);
  $('btn-start').disabled = list.length < MIN_PLAYERS;
  $('lobby-wait').classList.toggle('hidden', admin);
}

async function addBot() {
  if (!amAdmin()) return;
  await withBusy($('btn-add-bot'), async () => {
    const list = sortedPlayers();
    if (list.length >= MAX_PLAYERS) { toast('Room sudah penuh', 'err'); return; }
    const used = new Set(list.map(([, p]) => p.name));
    const name = BOT_NAMES.find((b) => !used.has(b)) || `Bot Pengurus ${list.length + 1}`;
    await App.backend.putPlayer(App.code, uid('bot'), { name, isBot: true, online: true, joinedAt: Date.now() });
    sfx.coin();
  });
}

async function startGame() {
  if (!amAdmin()) return;
  await withBusy($('btn-start'), async () => {
    const list = sortedPlayers();
    if (list.length < MIN_PLAYERS) { toast('Minimal 2 pengurus (boleh ditambah Bot)', 'err'); return; }
    const s = createInitialState(list);
    await App.backend.setState(App.code, s);
    await App.backend.updateMeta(App.code, { status: 'playing', hostId: App.me.id });
    sfx.invest();
  });
}

async function leaveRoom() {
  if (!App.code) return;
  const code = App.code;
  const inLobby = App.meta?.status === 'lobby';
  if (!inLobby && !confirm('Keluar dari permainan? Selama Anda keluar, Bot memainkan giliran Anda. Masuk lagi dengan kode room & nama yang sama untuk melanjutkan.')) return;
  try {
    if (inLobby) {
      const others = sortedPlayers().filter(([id, p]) => id !== App.me.id && !p.isBot);
      if (App.meta?.hostId === App.me.id) {
        if (others.length) await App.backend.updateMeta(code, { hostId: others[0][0] });
        else await App.backend.updateMeta(code, { status: 'closed' });
      }
      await App.backend.removePlayer(code, App.me.id);
    } else {
      await App.backend.goOffline(code, App.me.id);
    }
  } catch (err) {
    console.error(err);
  }
  exitToHome();
}

async function playAgain() {
  if (!amAdmin()) return;
  $('modal-win').classList.add('hidden');
  await App.backend.setState(App.code, null);
  await App.backend.updateMeta(App.code, { status: 'lobby' });
}

/* =====================================================================
 * CHAT & REAKSI
 * ===================================================================== */
function addSystemChat(text) {
  appendChatHTML(`<div class="chat-msg text-slate-500 italic">ℹ️ ${esc(text)}</div>`);
}
function appendChatHTML(html) {
  document.querySelectorAll('.chat-list').forEach((list) => {
    list.insertAdjacentHTML('beforeend', html);
    while (list.children.length > 80) list.firstElementChild.remove();
    list.scrollTop = list.scrollHeight;
  });
}
function onChatMsg(m) {
  if (!m || typeof m.text !== 'string') return;
  const key = m.id ?? `${m.ts}_${m.pid}`;
  if (App.chatSeen.has(key)) return;
  App.chatSeen.add(key);
  const time = new Date(m.ts || Date.now()).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  appendChatHTML(`<div class="chat-msg ${m.pid === App.me.id ? 'mine' : ''}"><b style="color:${safeColor(m.color)}">${esc(m.name)}</b><time>${time}</time><br>${esc(m.text)}</div>`);
  if (m.pid !== App.me.id && (m.ts || 0) > App.joinTs) sfx.chat();
}
async function sendChat(text) {
  const clean = text.trim().slice(0, 200);
  if (!clean || !App.code) return;
  const p = App.state?.p?.[App.me.id];
  await App.backend.sendChat(App.code, {
    pid: App.me.id, name: App.me.name || p?.name || 'Pengurus', color: p?.color || '#b91c1c', text: clean, ts: Date.now(),
  });
}
function onReactionMsg(r) {
  if (!r || !REACTIONS.includes(r.emoji)) return;
  if ((r.ts || 0) < App.joinTs - 5000) return;
  floatEmoji(r.emoji, r.name);
  sfx.reaction();
}
let lastReactionAt = 0;
async function sendReaction(emoji) {
  if (!App.code || !REACTIONS.includes(emoji)) return;
  if (Date.now() - lastReactionAt < 600) return;
  lastReactionAt = Date.now();
  await App.backend.sendReaction(App.code, { pid: App.me.id, name: App.me.name || 'Pengurus', emoji, ts: Date.now() });
}
function floatEmoji(emoji, name) {
  const layer = $('reaction-layer');
  const el = document.createElement('div');
  el.className = 'float-emoji';
  el.style.left = `${8 + Math.random() * 80}%`;
  el.style.setProperty('--rot', `${Math.round(Math.random() * 40 - 20)}deg`);
  el.innerHTML = `<div class="e">${emoji}</div>${name ? `<div class="n">${esc(name)}</div>` : ''}`;
  layer.appendChild(el);
  setTimeout(() => el.remove(), 3100);
}

/* =====================================================================
 * TOAST & EVENT BINDING
 * ===================================================================== */
function toast(msg, type = '') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  $('toast-wrap').appendChild(el);
  setTimeout(() => el.remove(), Math.min(9000, 2600 + msg.length * 45));
}

function humanAct(fn) {
  if (!isMyTurn()) { sfx.error(); toast('Belum giliran Anda atau animasi masih berjalan'); return; }
  sfx.click();
  if (!act((s) => { const r = fn(s); if (r !== false && s.afk === App.me.id) s.afk = null; return r; })) sfx.error();
}

const ACTIONS = {
  roll: () => humanAct(doRoll),
  buy: () => humanAct(doBuy),
  skip: () => humanAct(doSkip),
  fine: () => humanAct(doPayFine),
  free: () => humanAct(doUseFree),
  end: () => humanAct(doEndTurn),
  build: (d) => humanAct((s) => doBuild(s, Number(d.idx))),
  sell: (d) => humanAct((s) => doSell(s, Number(d.idx))),
  mortgage: (d) => humanAct((s) => doMortgage(s, Number(d.idx))),
  unmortgage: (d) => humanAct((s) => doUnmortgage(s, Number(d.idx))),
  info: (d) => openTileModal(Number(d.idx)),
  fin: (d) => openFinModal(d.pid),
  kur: () => humanAct(doTakeKur),
  kurpay: () => humanAct(doRepayKur),
  showwin: () => App.shown && openWinModal(App.shown),
  kick: (d) => {
    if (!amAdmin() || App.meta?.status !== 'lobby') return;
    App.backend.removePlayer(App.code, d.pid).catch((e) => toast(e.message, 'err'));
  },
};

function bindEvents() {
  $('btn-create').addEventListener('click', onCreateRoom);
  $('btn-join').addEventListener('click', onJoinRoom);
  $('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') onJoinRoom(); });
  $('player-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') onCreateRoom(); });
  $('btn-add-bot').addEventListener('click', addBot);
  $('btn-start').addEventListener('click', startGame);
  $('btn-leave-lobby').addEventListener('click', leaveRoom);
  $('btn-leave-game').addEventListener('click', leaveRoom);
  $('btn-finish').addEventListener('click', () => {
    if (amAdmin() && confirm('Selesaikan permainan sekarang? Pemenang ditentukan dari total aset.')) act(doFinishGame);
  });
  $('btn-play-again').addEventListener('click', playAgain);
  $('btn-win-close').addEventListener('click', () => closeModal('modal-win'));
  $('btn-win-home').addEventListener('click', () => { closeModal('modal-win'); leaveRoom(); });

  $('btn-copy-code').addEventListener('click', () => copyText(App.code, 'Kode room disalin'));
  $('btn-copy-link').addEventListener('click', () => copyText(inviteLink(App.code), 'Tautan undangan disalin'));
  bindSetupWizard();

  $('btn-mute').addEventListener('click', () => {
    sfx.toggle();
    updateMuteBtn();
    sfx.click();
  });

  document.querySelectorAll('.chat-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = form.querySelector('.chat-input');
      sendChat(input.value).catch((err) => toast(err.message, 'err'));
      input.value = '';
    });
  });

  document.querySelectorAll('.reaction-bar').forEach((bar) => {
    bar.innerHTML = REACTIONS.map((r) => `<button class="react-btn" data-react="${r}" title="Kirim reaksi">${r}</button>`).join('');
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-react]');
      if (btn) sendReaction(btn.dataset.react).catch((err) => toast(err.message, 'err'));
    });
  });

  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close]');
    if (closer) { closeModal(closer.dataset.close); return; }
    const btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const fn = ACTIONS[btn.dataset.act];
    if (fn) fn(btn.dataset);
  });
  $('modal-tile').addEventListener('click', (e) => { if (e.target.id === 'modal-tile') closeModal('modal-tile'); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal('modal-tile'); closeModal('modal-setup'); } });

  const unlock = () => sfx.unlock();
  document.addEventListener('pointerdown', unlock, { once: true });
  document.addEventListener('keydown', unlock, { once: true });
}

function updateMuteBtn() {
  $('btn-mute').textContent = sfx.muted ? '🔇' : '🔊';
  $('btn-mute').title = sfx.muted ? 'Aktifkan suara' : 'Matikan suara';
}

async function copyText(text, okMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okMsg, 'ok');
  } catch {
    prompt('Salin teks berikut:', text);
  }
}


/* =====================================================================
 * WIZARD MODE ONLINE (tanpa edit file)
 * ===================================================================== */
function inviteLink(code) {
  let url = `${location.origin}${location.pathname}?room=${code}`;
  if (getConfigSource() === 'browser') url += `#fb=${encodeConfig(getActiveConfig())}`;
  return url;
}

function openSetup() {
  const src = getConfigSource();
  $('btn-setup-clear').classList.toggle('hidden', src !== 'browser');
  $('setup-status').textContent = src === 'file'
    ? 'ℹ️ Konfigurasi sudah diisi di file firebase-config.js. Kosongkan file itu bila ingin memakai wizard ini.'
    : '';
  $('setup-status').className = 'text-sm mt-3 font-semibold text-slate-600';
  $('modal-setup').classList.remove('hidden');
}

function setSetupStatus(text, kind) {
  const el = $('setup-status');
  el.textContent = text;
  el.className = `text-sm mt-3 font-semibold ${kind === 'err' ? 'text-red-700' : kind === 'ok' ? 'text-green-700' : 'text-slate-600'}`;
}

function bindSetupWizard() {
  $('btn-open-setup').addEventListener('click', openSetup);
  $('btn-open-setup-2').addEventListener('click', openSetup);
  $('btn-open-setup-3')?.addEventListener('click', openSetup);
  $('btn-copy-rules').addEventListener('click', () => copyText($('rules-text').textContent, 'Rules disalin, tempel di tab Rules lalu Publish'));
  $('btn-setup-clear').addEventListener('click', () => {
    if (!confirm('Putuskan Mode Online di browser ini?')) return;
    clearRuntimeConfig();
    sessionStorage.removeItem('kdmp_room');
    location.href = location.pathname;
  });
  $('btn-setup-save').addEventListener('click', async () => {
    const btn = $('btn-setup-save');
    let cfg;
    try {
      cfg = parseConfigText($('setup-config').value);
    } catch (err) {
      setSetupStatus(`❌ ${err.message}`, 'err');
      sfx.error();
      return;
    }
    btn.disabled = true;
    setSetupStatus('⏳ Menguji koneksi ke database…');
    try {
      await testConnection(cfg);
      saveRuntimeConfig(cfg);
      setSetupStatus('✅ Berhasil! Memuat ulang ke Mode Online…', 'ok');
      sfx.win();
      setTimeout(() => { location.href = location.pathname; }, 1200);
    } catch (err) {
      setSetupStatus(`❌ ${err.message}`, 'err');
      sfx.error();
      btn.disabled = false;
    }
  });
}

const MODE_ICONS = {
  online: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M5 12.6a10 10 0 0 1 14 0"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><circle cx="12" cy="20" r="1.3" fill="currentColor"/></svg>',
  local: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M10.5 18.5h3"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.8a15 15 0 0 1 4.2-2.8M10 5.1a15 15 0 0 1 12 3.7"/><path d="M5 12.6a10 10 0 0 1 3.5-2.2M14.5 10.2a10 10 0 0 1 4.5 2.4"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M3 3l18 18"/></svg>',
};

/** Tanda status koneksi di header: ikon bulat + label. */
function setModeBadge(kind, label, info) {
  const b = $('mode-badge');
  if (!b) return;
  if (!b.querySelector('.mb-icon')) b.innerHTML = '<span class="mb-icon" aria-hidden="true"></span><span class="mb-label"></span>';
  b.classList.remove('online', 'local', 'warn');
  b.classList.add(kind);
  b.querySelector('.mb-icon').innerHTML = MODE_ICONS[kind];
  b.querySelector('.mb-label').textContent = label;
  if (info) b.dataset.info = info;
  b.setAttribute('aria-label', `Status: ${label}`);
}

/* =====================================================================
 * INISIALISASI
 * ===================================================================== */
async function init() {
  buildBoard();
  bindEvents();
  setInterval(tickTurnTimer, 250);
  updateMuteBtn();

  App.backend = await createBackend();
  window.addEventListener('kdmp-net-status', (e) => {
    const { type, text } = e.detail;
    toast(text, type === 'ok' ? '' : 'err');
    if (type === 'ok') setModeBadge('online', 'Online');
    else setModeBadge('warn', 'Putus', 'Koneksi internet terputus. Game mencoba menyambung ulang otomatis.');
  });
  $('mode-badge')?.addEventListener('click', () => toast($('mode-badge').dataset.info || 'Memuat…'));
  if (App.backend.mode === 'online') {
    setModeBadge('online', 'Online', 'Mode Online (Firebase): main bareng antar-HP.');
    $('online-notice')?.classList.remove('hidden');
    if ($('online-project')) $('online-project').textContent = getActiveConfig()?.projectId || '-';
    if (getConfigSource() === 'file') {
      $('online-hint').textContent = 'Dikonfigurasi lewat file firebase-config.js.';
      $('btn-open-setup-2').classList.add('hidden');
    }
  } else if (App.backend.mode === 'relay') {
    setModeBadge('online', 'Online', 'Mode Online: main bareng antar-HP dari kota mana pun.');
    $('relay-notice')?.classList.remove('hidden');
  } else {
    setModeBadge('local', 'Lokal', 'Mode Lokal: hanya bisa main di HP ini (lawan Bot).');
    $('local-notice')?.classList.remove('hidden');
  }

  $('player-name').value = localStorage.getItem('kdmp_name') || '';
  App.me.name = $('player-name').value;
  const roomParam = new URLSearchParams(location.search).get('room');
  if (roomParam) $('join-code').value = roomParam.toUpperCase().slice(0, 6);

  const saved = sessionStorage.getItem('kdmp_room');
  if (saved) {
    try {
      const meta = await App.backend.getMeta(saved);
      const players = await App.backend.getPlayers(saved);
      if (meta && meta.status !== 'closed' && players[App.me.id]) {
        App.me.name = players[App.me.id].name;
        await enterRoom(saved);
        return;
      }
    } catch (err) {
      console.warn(err);
    }
    sessionStorage.removeItem('kdmp_room');
  }
  showScreen('home');
}

init().catch((err) => {
  console.error(err);
  toast(`Gagal memulai aplikasi: ${err.message}`, 'err');
});
