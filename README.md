# 🐱 NekoStream - Modern Anime & Video Streaming Web App

Web Frontend modern, cepat, dan responsif berbasis **Vite + React (TypeScript) + Tailwind CSS** yang dirancang khusus untuk mengonsumsi API Scraper NekoPoi live (`https://name-neko-api.vercel.app`). Mendukung deployment instan ke **Vercel**.

---

## ✨ Fitur Utama

- 🚀 **Performa Tinggi dengan Vite 6 & React 18**: Waktu muat kilat, transisi halus, dan optimasi bundle produksi.
- 🎨 **Desain Modern Dark Cyberpunk / Anime UI**: Gradien neon, glassmorphism, responsive card grid, dan tema modern yang nyaman di mata.
- 🎬 **Multi-Server Embedded Video Player**:
  - Dukungan streaming server langsung (`Playmogo`, `Streampoi`, embed iframe).
  - Mode Bioskop (Theater Mode) & Mode Redup Layar (Lights Off).
  - Ekstraksi stream video background otomatis via API (`/api/extract` & `/api/jobs`).
  - Pemilih episode interaktif dengan auto-play episode pertama.
- 📥 **Pengelola Unduhan Multi-Kualitas**: Pengelompokan kualitas (1080p, 720p, 480p, 360p) dengan tombol penyedia langsung (Mp4Upload, PixelDrain, Mirror).
- 🔍 **Pencarian Cerdas & Cepat**:
  - Shortcut keyboard (tekan `/` di keyboard untuk langsung mencari).
  - Rekomendasi kata kunci populer (*Isekai, Maid, Elf, Cosplay, dll.*).
- 📂 **Jelajahi 5 Kategori & 78+ Genre**:
  - Kategori: *Hentai, 2D Animation, 3D Hentai, JAV, JAV Cosplay*.
  - Filter pencarian genre instan dengan selector limit (15, 30, 45, 60 konten).
- 🎲 **Fitur "Acak" (Surprise Me)**: Temukan anime / konten acak dengan satu klik langsung di navbar.
- 📅 **Jadwal Rilis & Update Tracker**: Pantau pembaruan berkala dari API.
- ⚡ **Video Extractor & Job Monitor Tool**: Halaman khusus untuk mengekstrak stream player dari URL postingan mana pun dan memantau status antrean job.
- 📚 **Perpustakaan Pribadi (LocalStorage)**:
  - **Daftar Favorit / Watchlist**: Simpan anime favorit tanpa perlu login database.
  - **Riwayat Tontonan (Watch History)**: Rekam episode terakhir yang ditonton beserta timestamp.
- 🛡️ **Peringatan Batas Usia 18+ (Age Verification Gate)**: Dialog konfirmasi usia yang tersimpan di browser.
- ⚙️ **Pengaturan Base URL Fleksibel**: Pengguna dapat mengganti API Base URL secara dinamis lewat modal pengaturan di antarmuka web.
- 📖 **DouyinDesu API Client**: Modul client terketik untuk seluruh inventaris endpoint DouyinDesu (`src/services/doujindesu.ts`), lihat [docs/doujindesu-api.md](docs/doujindesu-api.md).

---

## 📖 DoujinDesu API Client

Selain API Scraper NekoPoi, proyek ini menyertakan client untuk **DouyinDesu API** (`https://doujin.desu.xxx/api`):

- **Inventaris endpoint lengkap** terdokumentasi di [`docs/doujindesu-api.md`](docs/doujindesu-api.md) (public/content, auth, user/account, chapter PDF, taxonomy, admin, dan admin subscriptions).
- **Client terketik** di [`src/services/doujindesu.ts`](src/services/doujindesu.ts) dengan tipe di [`src/types/doujindesu.ts`](src/types/doujindesu.ts).
- Manajemen **token/session** (`Bearer`) via localStorage — `doujindesuApi.auth.login/register` menyimpan token secara otomatis.
- **Base URL dapat dikonfigurasi** lewat `VITE_DOUJINDESU_API_BASE_URL` (lihat `.env.example`) atau `setApiBaseUrl()` saat runtime.
- Decoding transparan untuk envelope respons `_enc_resp_` menggunakan protokol transport publik upstream; autentikasi dan pemeriksaan akses/VIP tetap diberlakukan oleh server.

Contoh pemakaian:

```ts
import { doujindesuApi } from './services/doujindesu';

const mangaList = await doujindesuApi.public.getMangaList({ limit: 20, offset: 0, type: 'manga' });
console.log(mangaList.items, mangaList.total);
const detail = await doujindesuApi.public.getManga('contoh-slug');
const pdf = await doujindesuApi.pdf.download(chapterId); // Blob
```

> ⚠️ Endpoint tidak terdokumentasi resmi dan dapat berubah kapan pun bundle frontend DouyinDesu diperbarui.

---

## 🩹 Mode Arsip Lokal (Fallback API)

Server scraper upstream (`https://name-neko-api.vercel.app`) dapat mengembalikan
`{"success": true, "data": null}` atau `data: []` untuk seluruh endpoint (mis. saat
scraper NekoPoi diblokir/diubah). Aplikasi **tidak lagi menampilkan halaman kosong**:
setiap endpoint jelajah otomatis memakai arsip yang dibundel di `src/data/` bila data
live kosong atau gagal dihubungi.

| Halaman | Sumber fallback |
|---|---|
| Beranda | `home_feed.json` (60 serial terbaru) + `jav_recent.json` (12 poster JAV asli) |
| Kategori | 5 kategori statis, isi dari arsip (Hentai/2D/3D/JAV/Cosplay) |
| Genre & Studio | `all_genres.json`, `all_producers.json`, `hentai_directory.json` |
| Direktori A-Z | `hentai_directory.json` + `jav_directory.json` |
| Pencarian | Arsip hentai + JAV |
| Jadwal | `upcoming_schedule.json` |
| Detail | Metadata arsip (episode/stream diberikan label "Mode Arsip Lokal") |

Data live selalu diprioritaskan saat tersedia. Jika API kembali normal, halaman otomatis
menampilkan data live tanpa perubahan konfigurasi.

### ⚡ Optimasi performa
- `hentai_directory.json` dan `jav_directory.json` dimuat lewat **dynamic import** (chunk
  terpisah + prefetch saat idle), sehingga bundle awal turun dari ~1,1 MB menjadi ~273 KB.
- Semua artwork NekoPoi dimuat lewat **Photon CDN** (edge cache global, ukuran
  disesuaikan `?w=...&quality=75`); host asli hanya dipakai sebagai cadangan.
  Memuat thumbnail langsung dari `nekopoi.care` membuat sebagian kartu menunggu
  sangat lama karena browser menahan request gambar yang lambat sebelum `error`.
- Overlay animasi loading (shimmer + sparkle berdenyut) tampil di atas gambar dan
  otomatis hilang lewat `onLoad`, polling `img.complete`, atau *safety timeout* 10 detik.
- Service Worker v6 menyajikan aset statis dengan **network-first** (cache hanya
  dipakai saat jaringan gagal/lambat), supaya bundle baru langsung terpakai
  setelah deploy dan tidak ada lagi tampilan versi lama.
- Service Worker tidak menyimpan gambar cross-origin yang *opaque* — respons
  error 403/429 sebelumnya bisa tersimpan permanen dan membuat poster tampak rusak.
- Placeholder gradien instan (tanpa spinner/retry delay) membuat kartu tidak terlihat
  kosong saat memuat, dan `onLoad` dicek ulang lewat `img.complete` agar gambar dari
  cache tidak tertahan transparan.

---
## 🎬 Catatan Ekstraksi Video (Error 403)

Server scraper upstream sering menyelesaikan job ekstraksi dengan
`{"success": false, "error": "Status: 403"}` karena Cloudflare/host video memblokir
IP data center. Sejak akhir 2026 halaman post NekoPoi juga **tidak lagi memuat
iframe player di HTML** — player dibangun dari API JSON internal situs. Karena itu
aplikasi mengambil link video **langsung dari API NekoPoi, dari browser pengguna**
(lihat `src/utils/scrapeEmbed.ts`):

1. `GET https://nekopoi.care/wp-json/wp/v2/posts?slug=<slug>&_fields=id`
   → ID post (WordPress REST, mengizinkan CORS). Kalau kosong berarti halaman
   itu **halaman seri** (`/hentai/<slug>/`, `/jav/<slug>/`, bukan episode):
   aplikasi mencari episode terbarunya lewat
   `wp/v2/posts?search=<judul>&orderby=date&order=desc` lalu memakai ID episode
   tersebut (kandidat dicoba satu per satu sampai ada `stream`).
2. Namespace API tema dibuat acak (mis. `F2fLJ.../api`) dan dirotasi, jadi
   didaftar dari `https://nekopoi.care/wp-json/` (`namespaces`) lalu di-cache 6 jam.
3. `GET https://nekopoi.care/wp-json/<namespace>/post2?id=<postId>`
   → `{"stream":[{"link":"https://playmogo.com/e/..."}]}` — endpoint yang dipakai
   player situs sendiri, jadi selalu berisi server/domain terbaru.
4. URL embed itu diputar sebagai iframe oleh browser pengguna, bukan server
   scraper, sehingga tidak kena blokir IP (403).
4b. Kalau judul/slug tidak ketemu sebagai post (halaman seri), episode dicari
   lewat `/api/search?q=<judul>` milik NekoPoi (mengembalikan `id` + `type`),
   lalu WP REST search, lalu daftar episode di HTML halaman seri.
4c. Aplikasi juga punya endpoint sendiri `api/streams.ts` (Vercel function) yang
   melakukan hal yang sama di server dan mengembalikan `{streams, debug}`. Klien
   mencobanya lebih dulu, jadi tetap jalan walau browser tidak bisa menjangkau
   `nekopoi.care` sama sekali. `vercel.json` mengecualikan `/api/*` dari
   fallback SPA supaya fungsi ini tidak tertelan `index.html`.
5. Prioritas **post id halaman itu sendiri**: hasil pencarian diurutkan menurut
   tanggal, jadi kalau dipakai duluan bisa memutar episode lain atau server yang
   lebih sedikit. ID dari slug selalu dipakai lebih dulu; pencarian hanya jadi
   cadangan untuk halaman seri. Kalau namespace API ternyata sudah dirotasi
   (`post2` menjawab dengan daftar stream kosong), namespace dibaca ulang lalu
   `post2` dicoba sekali lagi.
6. Fallback berlapis **tanpa menunggu berurutan**: request langsung dan ketiga
   proxy CORS publik (`allorigins`, `codetabs`, `corsproxy`) dijalankan bersama
   (proxy diberi jeda 700 ms), lalu jawaban pertama yang valid dipakai; kandidat
   post (slug, hasil search, WP REST, daftar episode) juga di-query paralel dan
   `post2` dipanggil untuk semuanya sekaligus. Kalau API JSON gagal, HTML halaman
   tetap diparse (`#nk-stream-N` iframe).
7. Hasil disimpan di `localStorage` 30 menit per halaman. Tombol **Scrape Ulang**
   di toolbar player memaksa pembacaan baru tanpa cache. Pencarian stream dimulai
   **bersamaan** dengan permintaan detail konten (bukan setelahnya), jadi video
   dan daftar server muncul secepat jawaban `post2`. Selama stream belum ada,
   area player hanya menampilkan spinner (tanpa panel teks/tombol), dan resolver
   mencoba ulang otomatis tiap 3 detik (tombol ikon retry muncul setelah 7 detik).
8. Job API (`/api/extract` + `/api/jobs`) tetap dipakai sebagai cadangan.
9. Notifikasi sukses ("Link Video Ditemukan") sudah dihapus — video/daftar server
   langsung muncul tanpa toast. Hanya kegagalan yang memunculkan toast singkat.

Catatan: kalau player embed tetap kosong, host video (Playmogo/DoodStream/
Streampoi) mungkin diblokir Internet Positif di jaringan Anda — gunakan tombol
**Tab Baru** atau VPN. Tidak ada domain embed yang di-hardcode.

---

## 🚀 Cara Menjalankan Secara Lokal (Development)

1. **Install Dependensi:**
   ```bash
   npm install
   ```

2. **Jalankan Development Server Vite:**
   ```bash
   npm run dev
   ```
   Buka peramban di `http://localhost:5173`.

3. **Build untuk Produksi:**
   ```bash
   npm run build
   ```

---

## ☁️ Panduan Deployment ke Vercel (1-Click / CLI / Git)

Aplikasi ini sudah dilengkapi dengan file `vercel.json` yang telah dikonfigurasi untuk Single Page Application (SPA) routing dan header keamanan.

### Cara 1: Menggunakan Vercel CLI (Paling Cepat)
```bash
npm install -g vercel
vercel
```
Ikuti petunjuk di terminal: pilih direktori saat ini dan gunakan preset **Vite**.

### Cara 2: Hubungkan dengan GitHub / GitLab
1. Unggah kode proyek ini ke repositori Git (GitHub/GitLab).
2. Masuk ke dashboard [Vercel](https://vercel.com).
3. Klik **"Add New..."** -> **"Project"** -> Import repositori Anda.
4. Framework Preset akan otomatis terdeteksi sebagai **Vite**.
5. *(Opsional)* Tambahkan Environment Variable:
   - `VITE_API_BASE_URL` = `https://name-neko-api.vercel.app`
6. Klik **Deploy**! Proyek akan langsung aktif dalam hitungan detik.

---

## 📡 Daftar Endpoint API yang Digunakan

Base API URL: `https://name-neko-api.vercel.app`

| Endpoint | Metode | Deskripsi |
|---|---|---|
| `/api/home?page=1` | `GET` | Beranda (Rekomendasi, Hentai Terbaru, Episode Terbaru, JAV Terbaru) |
| `/api/category` | `GET` | Daftar 5 kategori utama |
| `/api/genre` | `GET` | Daftar 78+ genre |
| `/api/bycategory?url=<url>&limit=30` | `GET` | Postingan berdasarkan URL kategori |
| `/api/bygenre?url=<url>&limit=30` | `GET` | Postingan berdasarkan URL genre |
| `/api/search?q=<kata>&limit=30` | `GET` | Pencarian konten berdasarkan kata kunci |
| `/api/detail?url=<url>` | `GET` | Detail lengkap post (sinopsis, info, episode, stream & download) |
| `/api/random` | `GET` | Mengambil detail 1 konten acak |
| `/api/schedule` | `GET` | Jadwal rilis dan pembaruan |
| `/api/extract?url=<url>` | `GET` | Memulai ekstraksi stream video background (menghasilkan `jobId` / embed) |
| `/api/jobs` | `GET` | Status seluruh background job ekstraksi |
| `/api/job/:id` | `GET` | Status job ekstraksi tertentu |

---

## 🐍 Script Pengujian Python

Script Python mandiri juga disertakan di `neko_api_client.py` untuk menguji dan memvalidasi seluruh endpoint sekaligus dari terminal:
```bash
python3 neko_api_client.py
```

---

## 📦 Struktur Proyek

```
.
├── public/
├── src/
│   ├── components/
│   │   ├── AgeWarningModal.tsx    # Dialog konfirmasi usia 18+
│   │   ├── BottomNav.tsx          # Navigasi bawah untuk mobile
│   │   ├── CategoryBrowser.tsx    # Penjelajah kategori konten
│   │   ├── DetailView.tsx         # Halaman detail & video player
│   │   ├── ExtractorTool.tsx      # Video stream extractor & monitor
│   │   ├── Footer.tsx             # Footer dan status API
│   │   ├── GenreBrowser.tsx       # Penjelajah 78+ genre
│   │   ├── HeroBanner.tsx         # Banner carousel pilihan utama
│   │   ├── HomeView.tsx           # Tampilan halaman utama
│   │   ├── ImageWithFallback.tsx  # Komponen gambar anti-blokir referrer
│   │   ├── LibraryView.tsx        # Favorit & Riwayat tontonan
│   │   ├── MediaCard.tsx          # Kartu media anime responsif
│   │   ├── Navbar.tsx             # Header navigasi & bar pencarian
│   │   ├── ScheduleView.tsx       # Jadwal rilis
│   │   ├── SearchView.tsx         # Pencarian dengan filter limit
│   │   ├── SettingsModal.tsx      # Pengaturan custom API Base URL
│   │   └── ToastContainer.tsx     # Notifikasi interaktif
│   ├── context/
│   │   └── AppContext.tsx         # State management & LocalStorage sync
│   ├── services/
│   │   └── api.ts                 # API Client terstruktur untuk semua endpoint
│   ├── types/
│   │   └── api.ts                 # TypeScript interfaces untuk data API
│   ├── utils/
│   │   └── parser.ts              # Metadata parsing helpers
│   ├── App.tsx                    # Komponen root aplikasi
│   ├── index.css                  # Tailwind styles & scrollbar
│   └── main.tsx                   # Entry point React
├── neko_api_client.py             # Script pengujian Python
├── package.json                   # Dependensi & script build
├── tailwind.config.js             # Konfigurasi tema dan warna
├── tsconfig.json                  # Konfigurasi TypeScript
├── vercel.json                    # Konfigurasi deployment Vercel
└── vite.config.ts                 # Konfigurasi Vite & dev server
```
