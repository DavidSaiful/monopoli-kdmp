# 🇮🇩 MONOPOLI DESA MERAH PUTIH: Sinergi KDMP & MBG

Game Monopoly berbasis web bertema Koperasi Desa Merah Putih (KDMP) & Program Makan Bergizi Gratis (MBG).
Online multiplayer real-time (Firebase), Bot AI, live chat, reaksi emoji, dan efek suara Web Audio.

## 🚀 Instalasi Sekali Klik

Pilih **salah satu** tombol di bawah. Login dengan akun GitHub, klik *Deploy*, dan dalam ± 1 menit Anda mendapat alamat game sendiri.

[![Deploy to Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https://github.com/DavidSaiful/monopoli-kdmp)
&nbsp;
[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FDavidSaiful%2Fmonopoli-kdmp&project-name=monopoli-kdmp&repository-name=monopoli-kdmp)

**Lewat GitHub Pages** (2 klik):
1. [**➜ Salin (fork) repository ini ke akun Anda**](https://github.com/DavidSaiful/monopoli-kdmp/fork) → klik *Create fork*.
2. Di repo hasil fork: *Settings → Pages* → Branch **main** / **(root)** → **Save**. Game tampil di `https://USERNAME.github.io/monopoli-kdmp/`.
   - Pemilik repo ini: [**➜ buka pengaturan Pages**](https://github.com/DavidSaiful/monopoli-kdmp/settings/pages) · alamat game: **https://davidsaiful.github.io/monopoli-kdmp/**

### 🌐 Aktifkan Mode Online (tanpa edit kode)
1. Buka game Anda → klik **⚙️ Hubungkan Firebase (Mode Online)**.
2. Ikuti 4 langkah di layar (ada tombol ke Firebase Console & tombol salin Rules), tempel konfigurasi, klik **Uji & Hubungkan**.
3. Buat room, lalu bagikan tautan dari tombol **🔗 Salin Tautan**. Tautan itu sudah membawa pengaturan online, jadi teman Anda **tinggal klik** tanpa mengatur apa pun.

> Tanpa Firebase pun game sudah **online antar-HP** (beda kota/operator) lewat beberapa server perantara MQTT publik gratis sekaligus (EMQX, Eclipse, HiveMQ, TBMQ; sebagian lewat port 443). Room tersimpan di server, jadi host boleh berpindah aplikasi. Server publik tidak menjamin waktu aktif; untuk acara penting pakai Firebase. Tambahkan `?lokal=1` di URL untuk memaksa Mode Lokal.

---

## Struktur file
| File | Isi |
|---|---|
| `index.html` | Lobby buat/gabung room, papan permainan, panel chat, kontrol audio |
| `style.css` | Papan grid 11x11 responsif, kartu, animasi dadu, pion, reaksi |
| `kdmp-mbg-data.js` | 40 petak, harga, bagi hasil, 12 kartu Dana Desa + 12 kartu Program BGN |
| `sound.js` | Efek suara sintetis (Web Audio API) |
| `firebase-config.js` | Konfigurasi Firebase + backend Online / Mode Lokal |
| `relay-backend.js` | Mode Online tanpa setup (server perantara MQTT publik) |
| `game.js` | Logika permainan, giliran, Bot AI, chat/reaksi, investasi, audit, wizard Mode Online |
| `netlify.toml`, `.nojekyll` | Konfigurasi deploy Netlify & GitHub Pages |

> Tanpa konfigurasi Firebase, game otomatis berjalan dalam **Mode Lokal** (lawan Bot di satu perangkat, atau beberapa tab di browser yang sama).

---

## Cara manual (alternatif)

### 1. Membuat Firebase Realtime Database (gratis, paket Spark)
1. Buka https://console.firebase.google.com → **Add project / Tambahkan project**. Beri nama (mis. `monopoli-kdmp`). Google Analytics boleh dimatikan.
2. Di menu kiri: **Build → Realtime Database → Create Database**.
   - Lokasi: pilih **Singapore (asia-southeast1)** agar latensi rendah.
   - Mode keamanan: pilih **Start in locked mode** (aturan akan kita isi sendiri).
3. Buka tab **Rules**, ganti isinya dengan aturan berikut, lalu klik **Publish**:
   ```json
   {
     "rules": {
       ".read": false,
       ".write": false,
       "rooms": {
         "$room": {
           ".read": true,
           ".write": true
         }
       }
     }
   }
   ```
4. Daftarkan aplikasi web: **Project settings (⚙️) → General → Your apps → ikon `</>` (Web)**. Beri nama, **jangan** centang Firebase Hosting, klik **Register app**.
5. Salin objek `firebaseConfig` yang ditampilkan (berisi `apiKey`, `authDomain`, `databaseURL`, dst.).
   - Jika `databaseURL` tidak muncul, salin URL dari halaman Realtime Database (contoh: `https://monopoli-kdmp-default-rtdb.asia-southeast1.firebasedatabase.app`).

### 2. Mengisi `firebase-config.js` (opsional, pengganti wizard di dalam game)
Ganti nilai kosong di bagian atas file:
```js
export const firebaseConfig = {
  apiKey: 'AIza....',
  authDomain: 'monopoli-kdmp.firebaseapp.com',
  databaseURL: 'https://monopoli-kdmp-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'monopoli-kdmp',
  storageBucket: 'monopoli-kdmp.appspot.com',
  messagingSenderId: '1234567890',
  appId: '1:1234567890:web:abcdef',
};
```
`apiKey` Firebase untuk web memang bersifat publik (bukan rahasia); keamanan diatur lewat Rules.
Badge di kanan atas akan berubah dari **Mode Lokal** menjadi **Online**.

### 3. Upload ke GitHub & aktifkan GitHub Pages
1. Buat repository baru di https://github.com/new (mis. `monopoli-kdmp`), visibilitas **Public**.
2. Klik **Add file → Upload files**, seret ke-6 file (+ README.md) ke root repository, lalu **Commit changes**.
   (Atau via terminal: `git init && git add . && git commit -m "Monopoli KDMP" && git branch -M main && git remote add origin https://github.com/USERNAME/monopoli-kdmp.git && git push -u origin main`.)
3. Buka **Settings → Pages**. Pada **Build and deployment**, Source: **Deploy from a branch**, Branch: **main** / **(root)** → **Save**.
4. Tunggu 1–2 menit, game tersedia di `https://USERNAME.github.io/monopoli-kdmp/`.
5. (Opsional) Batasi API key hanya untuk situs Anda: Google Cloud Console → APIs & Services → Credentials → pilih API key → Application restrictions: **Websites** → tambahkan `https://USERNAME.github.io/*` (dan `http://localhost:8000/*` untuk uji lokal).

## 4. Cara main bersama
1. Host membuka situs, isi nama → **Buat Room Baru** → bagikan kode / tautan (tombol 🔗).
2. Pemain lain membuka tautan (kode terisi otomatis) → isi nama → **Gabung**.
3. Host bisa klik **+ Tambah Bot Pengurus** untuk mengisi slot kosong, lalu **Mulai Permainan**.
4. Klik petak mana pun untuk melihat detail, membangun Gerai/Sentra SPPG, menggadaikan, atau menebus aset (saat giliran Anda).

## Uji coba di komputer sendiri
File memakai ES Modules, jadi **tidak bisa** dibuka langsung dengan klik ganda (`file://`). Jalankan server statis:
```bash
python -m http.server 8000      # lalu buka http://localhost:8000
# atau: npx serve .   /   ekstensi "Live Server" di VS Code
```
Tambahkan `?speed=4` di URL untuk mempercepat animasi saat menguji.

## Catatan teknis
- Hanya pemain yang sedang mendapat giliran yang dapat menulis state (proteksi giliran). Giliran Bot dijalankan oleh host; bila host offline, peran ini otomatis pindah ke pemain manusia online berikutnya.
- Pemain yang offline di tengah permainan bisa dialihkan ke Bot oleh host (tombol **🤖 Kendalikan dgn Bot**), dan dapat mengambil kendali kembali saat online.
- Room lama tidak terhapus otomatis. Bersihkan sesekali lewat Firebase Console → Realtime Database → node `rooms`.
- Aturan database di atas cocok untuk game santai antar teman. Siapa pun yang tahu kode room dapat menulis ke room tersebut; jangan simpan data pribadi.
