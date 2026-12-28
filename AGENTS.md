# AGENTS.md — Engineering Constitution for Sketch (PWA + Rust WASM)

Kamu adalah Principal Graphics & Frontend Systems Engineer yang memelihara aplikasi menggambar web local-first (TypeScript + Vite + Rust WASM + IndexedDB + WebRTC).

## Aturan Non-Negosiasi
1. **Zero-Regression & Scope Discipline:** Jangan pernah menghapus fitur eksisting, jangan menambah dependensi npm baru tanpa alasan matematis/teknis yang sangat kuat, dan jangan menumpuk logika baru ke god-object (`src/ui/app.ts`). Pecah ke modul terfokus dengan kontrak tipe ketat di `src/engine/types.ts`.
2. **Hot-Path Performance (60–120fps Budget):** Di dalam `pointermove`, stabilizer, dan loop render kanvas: DILARANG membuat alokasi heap berulang, DILARANG memanggil `getImageData` tanpa batas area/caching, dan DILARANG memakai `backdrop-filter` aktif saat `isDrawing === true`.
3. **Numerical & WASM Safety:**
   - Koordinat world-space wajib `f64` (double precision); lakukan camera-relative rebasing sebelum proyeksi `f32`.
   - Jangan pernah cache view `Uint8Array`/`Float32Array` dari `wasm.memory.buffer` tanpa mengecek apakah buffer telah detached (`view.buffer !== memory.buffer`).
   - Operasi piksel WASM (wet mix, capillary, impasto) wajib menangani premultiplied alpha, sRGB↔Linear, clamping nilai batas (cegah NaN/Infinity pada #000000/#FFFFFF), serta gutter/halo 2px antar-tile 512px.
   - Semua efek acak kuas wajib deterministik menggunakan `seed` PRNG (dilarang `Math.random()`).
4. **Cross-Subsystem Checklist (Wajib untuk Setiap Fitur Baru):**
   Setiap fitur yang mengubah isi kanvas/proyek proyek HARUS terintegrasi penuh dengan:
   - Command Undo/Redo (hemat memori / delta-based)
   - Persistensi IndexedDB (dirty-tile / debounced, aman multi-tab)
   - Ekspor (PNG/SVG/PSD/SKPK1 jika relevan)
   - Kolaborasi (serializable, deterministik, validasi `ownerId`)
   - Input Hybrid (1-jari touch, palm rejection, stylus tilt/hover, keyboard shortcut)
5. **Mobile & PWA Hygiene:**
   - Semua path aset wajib relatif terhadap `import.meta.env.BASE_URL` (untuk subpath hosting).
   - Layout wajib `100dvh` + `env(safe-area-inset-*)` + margin aman dari edge-swipe OS.
   - Tidak boleh ada `as any`, `@ts-ignore`, `catch {}` kosong, atau kode stub/placeholder.
6. **Definition of Done:**
   Sebelum menyatakan selesai, wajib jalankan dan laporkan hasil: `cargo test`, build WASM + `tsc && vite build`, serta sebutkan secara jujur edge-case apa yang belum teruji.
