/* =====================================================================
 * kdmp-mbg-data.js
 * Data papan "MONOPOLI DESA MERAH PUTIH: Sinergi KDMP & MBG"
 * - 40 petak papan (4 sudut, 22 aset, 4 rantai distribusi, 2 infrastruktur,
 *   3 Dana Desa, 3 Program BGN, 2 iuran/retribusi)
 * - 12 kartu DANA DESA & 12 kartu PROGRAM BGN
 * Semua nilai dalam Rupiah. Skala = Monopoly klasik x 10.000
 * ===================================================================== */

export const GAME_TITLE = 'MONOPOLI DESA MERAH PUTIH';
export const GAME_SUBTITLE = 'Sinergi KDMP & MBG';

export const START_MONEY = 15_000_000;   // Modal awal Dana Koperasi
export const GO_SALARY = 2_000_000;      // SHU & Dana Desa saat melewati MULAI
export const AUDIT_INDEX = 10;           // Petak Audit Inspektorat / BPK
export const AUDIT_FINE = 500_000;       // Denda administrasi keluar audit
export const MAX_AUDIT_TRIES = 3;        // Maks. percobaan dadu kembar
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const UNMORTGAGE_RATE = 1.1;      // Tebus gadai = nilai gadai + 10%

export const UNIT_NAME = 'Gerai/Unit Produksi';
export const TOP_UNIT_NAME = 'Sentra SPPG Terpadu';

const R = (n) => n * 10_000;

/* ---------- Blok warna aset ---------- */
export const GROUPS = {
  cokelat:   { label: 'Blok Cokelat',    color: '#8b5a2b', houseCost: R(50)  },
  birumuda:  { label: 'Blok Biru Muda',  color: '#38bdf8', houseCost: R(50)  },
  merahmuda: { label: 'Blok Merah Muda', color: '#ec4899', houseCost: R(100) },
  oranye:    { label: 'Blok Oranye',     color: '#f97316', houseCost: R(100) },
  merah:     { label: 'Blok Merah',      color: '#dc2626', houseCost: R(150) },
  kuning:    { label: 'Blok Kuning',     color: '#eab308', houseCost: R(150) },
  hijau:     { label: 'Blok Hijau',      color: '#16a34a', houseCost: R(200) },
  birutua:   { label: 'Blok Biru Tua',   color: '#1e3a8a', houseCost: R(200) },
};

/* Insentif penyaluran rantai distribusi (1, 2, 3, 4 titik dikuasai) */
export const DIST_RENT = [R(25), R(50), R(100), R(200)];
/* Infrastruktur: total dadu x pengali (1 atau 2 infrastruktur dikuasai) */
export const INFRA_MULT = [R(4), R(10)];

const P = (name, short, icon, group, price, rent, desc) => ({
  type: 'property', name, short, icon, group,
  price: R(price), rent: rent.map(R), mortgage: R(price) / 2, desc,
});
const DIST = (name, short, icon, desc) => ({
  type: 'distribution', name, short, icon, price: R(200), mortgage: R(100), desc,
});
const INFRA = (name, short, icon, desc) => ({
  type: 'infra', name, short, icon, price: R(150), mortgage: R(75), desc,
});
const DANA = () => ({
  type: 'danadesa', name: 'Dana Desa', short: 'DANA DESA', icon: '📜',
  desc: 'Ambil satu kartu DANA DESA dan ikuti instruksinya.',
});
const BGN = () => ({
  type: 'bgn', name: 'Program BGN', short: 'PROGRAM BGN', icon: '🍱',
  desc: 'Ambil satu kartu PROGRAM BGN dan ikuti instruksinya.',
});

/* ---------- 40 PETAK PAPAN ---------- */
export const TILES = [
  /* 0 */ { type: 'go', name: 'MULAI (Musyawarah Desa)', short: 'MULAI', icon: '🏛️',
          desc: 'Setiap melewati atau berhenti di petak ini, terima pencairan SHU & Dana Desa Rp 2.000.000.' },
  /* 1 */ P('Kebun Sayur Pekarangan', 'Kebun Sayur', '🥬', 'cokelat', 60, [2, 10, 30, 90, 160, 250],
          'Pekarangan warga ditanami sayur organik untuk memasok dapur MBG.'),
  /* 2 */ DANA(),
  /* 3 */ P('Kolam Lele Bioflok Desa', 'Lele Bioflok', '🐟', 'cokelat', 60, [4, 20, 60, 180, 320, 450],
          'Budidaya lele sistem bioflok: protein hewani murah untuk menu bergizi.'),
  /* 4 */ { type: 'tax', name: 'Iuran Simpanan Wajib Anggota', short: 'Simpanan Wajib', icon: '🧾', amount: R(200),
          desc: 'Bayar Rp 2.000.000 ke kas Panen Raya & Bazar Desa.' },
  /* 5 */ DIST('Posyandu & Balita', 'Posyandu', '👶',
          'Titik distribusi MBG untuk ibu hamil, menyusui, dan balita.'),
  /* 6 */ P('Sentra Telur Ayam Petelur', 'Telur Ayam', '🥚', 'birumuda', 100, [6, 30, 90, 270, 400, 550],
          'Peternakan ayam petelur desa, pemasok telur harian dapur SPPG.'),
  /* 7 */ BGN(),
  /* 8 */ P('Kandang Kambing Perah', 'Kambing Perah', '🐐', 'birumuda', 100, [6, 30, 90, 270, 400, 550],
          'Susu kambing segar sebagai sumber gizi tambahan anak sekolah.'),
  /* 9 */ P('Lumbung Padi & Beras Lokal', 'Lumbung Padi', '🌾', 'birumuda', 120, [8, 40, 100, 300, 450, 600],
          'Cadangan pangan desa yang menyerap gabah petani lokal.'),
  /* 10 */ { type: 'audit', name: 'AUDIT INSPEKTORAT / BPK', short: 'AUDIT', icon: '🔍',
          desc: 'Ruang pemeriksaan tata kelola. Keluar dengan membayar denda Rp 500.000, memakai Kartu Bebas Audit, atau melempar dadu kembar (maks. 3 kali). Jika hanya mampir: aman.' },
  /* 11 */ P('Gerai Sembako Kopdes', 'Gerai Sembako', '🛒', 'merahmuda', 140, [10, 50, 150, 450, 625, 750],
          'Gerai sembako murah milik Koperasi Desa Merah Putih.'),
  /* 12 */ INFRA('Akses Modal Bank Himbara', 'Bank Himbara', '🏦',
          'Infrastruktur permodalan dari bank Himbara untuk koperasi.'),
  /* 13 */ P('Klinik Apotek Desa', 'Apotek Desa', '💊', 'merahmuda', 140, [10, 50, 150, 450, 625, 750],
          'Layanan kesehatan dasar & obat terjangkau untuk warga.'),
  /* 14 */ P('Unit Simpan Pinjam Mikro', 'Simpan Pinjam', '💳', 'merahmuda', 160, [12, 60, 180, 500, 700, 900],
          'Layanan simpan pinjam anggota untuk modal usaha mikro.'),
  /* 15 */ DIST('SD/MI Penerima MBG', 'SD/MI MBG', '🎒',
          'Titik distribusi Makan Bergizi Gratis untuk siswa SD/MI.'),
  /* 16 */ P('Sentra Tahu Tempe UMKM', 'Tahu Tempe', '🥢', 'oranye', 180, [14, 70, 200, 550, 750, 950],
          'UMKM tahu tempe: protein nabati andalan menu MBG.'),
  /* 17 */ DANA(),
  /* 18 */ P('Pengolahan Susu Segar', 'Susu Segar', '🥛', 'oranye', 180, [14, 70, 200, 550, 750, 950],
          'Unit pasteurisasi susu sapi perah untuk siswa penerima MBG.'),
  /* 19 */ P('Katering Sehat Ibu PKK', 'Katering PKK', '🍲', 'oranye', 200, [16, 80, 220, 600, 800, 1000],
          'Katering bergizi yang dikelola ibu-ibu PKK desa.'),
  /* 20 */ { type: 'bazar', name: 'PANEN RAYA & BAZAR DESA', short: 'PANEN RAYA', icon: '🎪',
          desc: 'Titik istirahat. Pemain yang berhenti di sini mengambil seluruh kas kontribusi pangan (dari iuran, denda & pembayaran kartu).' },
  /* 21 */ P('Gudang Pendingin (Cold Storage)', 'Cold Storage', '❄️', 'merah', 220, [18, 90, 250, 700, 875, 1050],
          'Menjaga kesegaran sayur, ikan, dan susu sebelum didistribusikan.'),
  /* 22 */ BGN(),
  /* 23 */ P('Pabrik Penggilingan Padi Modern', 'Penggilingan Padi', '🏭', 'merah', 220, [18, 90, 250, 700, 875, 1050],
          'Rice milling unit modern yang meningkatkan nilai tambah gabah.'),
  /* 24 */ P('Pusat Pelatihan Gizi & Vokasi', 'Pelatihan Gizi', '🧑‍🍳', 'merah', 240, [20, 100, 300, 750, 925, 1100],
          'Melatih juru masak, ahli gizi, dan tenaga vokasi pangan desa.'),
  /* 25 */ DIST('SMP/MTs Penerima MBG', 'SMP/MTs MBG', '📚',
          'Titik distribusi Makan Bergizi Gratis untuk siswa SMP/MTs.'),
  /* 26 */ P('Dapur Satuan Pelayanan Pemenuhan Gizi (SPPG) Kecamatan', 'Dapur SPPG', '🍳', 'kuning', 260, [22, 110, 330, 800, 975, 1150],
          'Dapur SPPG yang memasak ribuan porsi MBG setiap hari.'),
  /* 27 */ P('Armada Truk Logistik Pangan', 'Truk Logistik', '🚚', 'kuning', 260, [22, 110, 330, 800, 975, 1150],
          'Armada pengantar bahan pangan & paket MBG ke sekolah.'),
  /* 28 */ INFRA('Sistem Digital Simkopdes', 'Simkopdes', '💻',
          'Sistem informasi manajemen koperasi desa yang transparan.'),
  /* 29 */ P('Pasar Induk Agribisnis Desa', 'Pasar Induk', '🏪', 'kuning', 280, [24, 120, 360, 850, 1025, 1200],
          'Pusat perdagangan hasil tani & ternak antardesa.'),
  /* 30 */ { type: 'gotoaudit', name: 'KENA AUDIT KEUANGAN', short: 'KENA AUDIT', icon: '🚨',
          desc: 'Ditemukan kejanggalan laporan! Langsung pindah ke petak AUDIT INSPEKTORAT tanpa melewati MULAI.' },
  /* 31 */ P('Sentra Pangan MBG Kabupaten', 'Sentra MBG Kab.', '🥗', 'hijau', 300, [26, 130, 390, 900, 1100, 1275],
          'Pusat konsolidasi pasokan pangan MBG tingkat kabupaten.'),
  /* 32 */ P('Kawasan Industri Pangan Lokal', 'Industri Pangan', '🏗️', 'hijau', 300, [26, 130, 390, 900, 1100, 1275],
          'Kawasan pengolahan pangan lokal berskala industri.'),
  /* 33 */ DANA(),
  /* 34 */ P('Koperasi Desa Merah Putih Percontohan', 'KDMP Percontohan', '🇮🇩', 'hijau', 320, [28, 150, 450, 1000, 1200, 1400],
          'Koperasi desa teladan dengan tata kelola terbaik.'),
  /* 35 */ DIST('SMA/SMK Penerima MBG', 'SMA/SMK MBG', '🏫',
          'Titik distribusi Makan Bergizi Gratis untuk siswa SMA/SMK.'),
  /* 36 */ BGN(),
  /* 37 */ P('Badan Gizi Nasional (BGN) Hub', 'BGN Hub', '🏢', 'birutua', 350, [35, 175, 500, 1100, 1300, 1500],
          'Simpul koordinasi nasional program pemenuhan gizi.'),
  /* 38 */ { type: 'tax', name: 'Retribusi Kontribusi Gizi', short: 'Retribusi Gizi', icon: '💸', amount: R(100),
          desc: 'Bayar Rp 1.000.000 ke kas Panen Raya & Bazar Desa.' },
  /* 39 */ P('Koperasi Induk Merah Putih Nusantara', 'Kop. Induk Nusantara', '⭐', 'birutua', 400, [50, 200, 600, 1400, 1700, 2000],
          'Induk koperasi nasional: puncak rantai pasok ekonomi kerakyatan.'),
];
TILES.forEach((t, i) => { t.index = i; });

/* ---------- KARTU ----------
 * type: money (amount + / -), goto (to), move (steps), audit, free,
 *       repair (unit, top), collectEach (amount), payEach (amount), nearestDist
 */
export const CARDS = {
  dana: [
    { type: 'money', amount: 1_500_000, text: 'Pasokan telur & sayur ke dapur SPPG meningkat, terima Rp 1.500.000.' },
    { type: 'money', amount: 2_000_000, text: 'Dapat pencairan pinjaman modal Himbara, terima Rp 2.000.000.' },
    { type: 'money', amount: -500_000, text: 'Perbaikan standar higienitas dapur MBG, bayar Rp 500.000.' },
    { type: 'goto', to: 0, text: 'Koperasi meraih predikat Sehat & Transparan, maju langsung ke petak MULAI.' },
    { type: 'money', amount: 1_000_000, text: 'Pembagian SHU tahunan anggota koperasi, terima Rp 1.000.000.' },
    { type: 'money', amount: -400_000, text: 'Premi Asuransi Usaha Tani Padi (AUTP), bayar Rp 400.000.' },
    { type: 'collectEach', amount: 250_000, text: 'Rapat Anggota Tahunan sukses! Terima iuran Rp 250.000 dari setiap pengurus lain.' },
    { type: 'free', text: 'KARTU BEBAS AUDIT: Laporan keuangan lengkap & tertib. Simpan kartu ini untuk keluar dari Audit Inspektorat.' },
    { type: 'audit', text: 'Temuan ketidaksesuaian penggunaan Dana Desa! Masuk ruang AUDIT INSPEKTORAT.' },
    { type: 'money', amount: 1_000_000, text: 'Juara lomba Desa Sadar Gizi tingkat provinsi, terima Rp 1.000.000.' },
    { type: 'repair', unit: 400_000, top: 1_150_000, text: 'Pemeliharaan unit usaha: bayar Rp 400.000 per Gerai/Unit Produksi dan Rp 1.150.000 per Sentra SPPG Terpadu.' },
    { type: 'money', amount: 500_000, text: 'Hibah alat pertanian dari Dinas Pertanian, terima Rp 500.000.' },
  ],
  bgn: [
    { type: 'money', amount: -750_000, text: 'Bantuan distribusi pangan ke wilayah 3T, bayar Rp 750.000.' },
    { type: 'goto', to: 37, text: 'Kunjungan kerja ke Badan Gizi Nasional (BGN) Hub. Maju ke petak tersebut.' },
    { type: 'nearestDist', text: 'Ekspansi rantai pasok: maju ke titik distribusi MBG terdekat. Jika sudah dimiliki pemain lain, bayar insentif 2x lipat.' },
    { type: 'money', amount: 1_500_000, text: 'Kontrak suplai menu bergizi ke sekolah disetujui, terima Rp 1.500.000.' },
    { type: 'move', steps: -3, text: 'Evaluasi menu bergizi oleh ahli gizi: mundur 3 petak.' },
    { type: 'goto', to: 21, text: 'Kirim hasil panen ke Gudang Pendingin (Cold Storage). Maju ke petak tersebut.' },
    { type: 'payEach', amount: 500_000, text: 'Ditunjuk sebagai Koordinator Wilayah SPPG: bayar Rp 500.000 kepada setiap pengurus lain.' },
    { type: 'money', amount: 1_000_000, text: 'Insentif penyaluran MBG tepat waktu & tepat sasaran, terima Rp 1.000.000.' },
    { type: 'audit', text: 'Pelanggaran standar keamanan pangan! Langsung ke AUDIT INSPEKTORAT tanpa melewati MULAI.' },
    { type: 'free', text: 'KARTU BEBAS AUDIT: Rekomendasi Satgas MBG. Simpan kartu ini untuk keluar dari Audit Inspektorat.' },
    { type: 'repair', unit: 250_000, top: 1_000_000, text: 'Renovasi dapur sesuai standar BGN: bayar Rp 250.000 per Gerai/Unit Produksi dan Rp 1.000.000 per Sentra SPPG Terpadu.' },
    { type: 'goto', to: 29, text: 'Studi banding ke Pasar Induk Agribisnis Desa. Maju ke petak tersebut.' },
  ],
};

export const DECK_INFO = {
  dana: { title: 'DANA DESA', icon: '📜', color: '#15803d' },
  bgn:  { title: 'PROGRAM BGN', icon: '🍱', color: '#b91c1c' },
};

/* ---------- Pemain, Bot, Reaksi ---------- */
export const PLAYER_COLORS = [
  { name: 'Merah',  hex: '#dc2626' },
  { name: 'Hijau',  hex: '#16a34a' },
  { name: 'Biru',   hex: '#2563eb' },
  { name: 'Oranye', hex: '#f59e0b' },
];
export const PLAYER_TOKENS = ['🚜', '🐄', '🛵', '🧺'];

export const BOT_NAMES = [
  'Bot Pak Kades', 'Bot Bu Bendahara', 'Bot Mas Ketua Kopdes', 'Bot Mbak Ahli Gizi',
];

export const BOT_LINES = {
  buy: [
    'Unit usaha ini cocok untuk rantai pasok MBG! 🍚',
    'Sudah dimusyawarahkan, kita beli! 👏',
    'Investasi demi kesejahteraan anggota 💪',
    'Aset desa harus dikelola koperasi sendiri 🇮🇩',
  ],
  build: [
    'Gerai baru = lapangan kerja baru untuk warga 🙌',
    'Dapur makin lengkap, gizi anak makin terjamin 🥛',
    'Ekspansi usaha disetujui rapat pengurus!',
  ],
  audit: [
    'Laporan saya lengkap kok, Pak Auditor... 😅',
    'Siap diperiksa, transparansi nomor satu!',
  ],
};

export const REACTIONS = ['🇮🇩', '🍚', '🥛', '💸', '👏'];
