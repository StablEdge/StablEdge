<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: ejen AI yang benar-benar menyiapkan kerja di komputer anda" width="880" />
</p>

<p align="center">
  StablEdge Me ialah pembantu AI yang berjalan pada komputer anda. Sambungkan model anda sendiri dan biarkan ia mengubah kod, menjalankan ujian, mengendalikan pelayar atau menyusun fail Word, Excel dan PowerPoint; tugas besar boleh dipecahkan kepada sub-ejen untuk bekerja serentak.<br/>
  Tidak perlu mendaftar akaun StablEdge, permintaan model dihantar terus dari komputer anda kepada penyedia atau model tempatan yang anda pilih.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <b>Bahasa Melayu</b>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="Tetingkap utama StablEdge Me" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Laman web</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Muat turun</b></a> ·
  <a href="#get-started-in-three-steps">Mula guna</a> ·
  <a href="#how-it-works">Cara ia berfungsi</a> ·
  <a href="#faq">Soalan lazim</a> ·
  <a href="CONTRIBUTING.md">Menyumbang</a>
</p>

## Kenapa StablEdge Me

**Model anda, komputer anda.**
Sambungkan penyedia seperti OpenAI, Anthropic, DeepSeek, Qwen, Kimi dan lain-lain, mana-mana API yang serasi dengan OpenAI atau Anthropic, atau model tempatan Ollama, vLLM dan LM Studio. Teras model berjalan sebagai proses tempatan bersama aplikasi, dan permintaan dihantar terus kepada penyedia. API Key disimpan secara lalai dalam stor kredensial sistem dan tidak akan masuk ke dalam konteks model; setiap Key hanya dihantar ke alamat yang anda sahkan semasa menyimpannya, dan jika alamat itu berubah, anda perlu mengesahkannya dahulu.

**Menulis kod seperti bersama satu pasukan kejuruteraan.**
Ejen membaca keseluruhan repositori dahulu sebelum bertindak: mengubah kod, menjalankan build dan ujian, membaca ralat dan terus membaiki sehingga lulus. Editor kod dan terminal terbina dalam; commit, cabang dan penyelesaian konflik Git semuanya boleh dilakukan; setiap perbualan boleh membuka worktree sendiri tanpa menyentuh perubahan yang sedang anda buat. Jika GitHub Actions atau GitLab CI gagal, ia boleh membaca log kegagalan, membaikinya dan menjalankan semula. Ia juga boleh bekerja di pelayan jauh melalui SSH. Letakkan fail peraturan dalam projek, dan ia akan menulis kod mengikut konvensyen pasukan anda.

**Bukan sekadar kod.**
Fail, pelayar, Word, Excel dan PowerPoint juga boleh disunting terus. Setiap perubahan direkodkan mengikut perbualan, dan boleh dibatalkan sepenuhnya atau sebahagian. Operasi berisiko tinggi bertanya kepada anda dahulu.

**Satu Ejen membawa satu pasukan.**
Tugas besar boleh dipecahkan kepada sub-ejen yang berjalan serentak: yang jenis penyelidikan hanya membaca dan menulis laporan; yang jenis pelaksana mengubah kod pada cabang git masing-masing yang berasingan, tidak saling menimpa, dan selepas disemak barulah digabungkan kembali ke ruang kerja anda.

**Ia mengembangkan dirinya sendiri.**
Menyokong Skill, pemalam dan pelayan MCP. Ejen boleh menulis pemalam atau Skill baharu untuk anda. Perubahan jenis kod hanya dimuatkan selepas anda sahkan, dan anda boleh kembali ke versi sebelumnya pada bila-bila masa.

**Ingat, dan mudah dicari.**
Pangkalan pengetahuan tempatan mengindeks dokumen anda tanpa memuat naiknya. Memori jangka panjang mengingati pilihan dan konvensyen projek anda. Perbualan boleh dicari sepenuhnya, dan juga boleh dijalankan secara automatik pada masa yang ditetapkan.

**Boleh digunakan walaupun jauh dari komputer.**
Kawal komputer di rumah dari jauh melalui saluran IM.

**Jelas berapa banyak yang dibelanjakan.**
Statistik token dan kos mengikut hari, model dan perbualan. Harga unit boleh anda isi sendiri, atau biarkan Ejen mengisinya mengikut senarai harga rasmi.

## Demo

**Pelancaran pertama: sambungkan satu model dan terus mula bersembang**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Menyambungkan model pada pelancaran pertama" width="880" /></p>

**Sub-ejen masing-masing membuka cabang dan mengubah kod secara serentak, digabungkan selepas disemak**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-ejen mengubah kod secara serentak" width="880" /></p>

**Satu ayat untuk merumuskan invois PDF menjadi Excel**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Invois diringkaskan ke dalam Excel" width="880" /></p>

**Buka mod penciptaan pemalam, Ejen menulis pemalam untuk dirinya sendiri, dimuatkan hanya selepas anda setuju**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Ejen menulis pemalam" width="880" /></p>

**Ejen membuka pelayar untuk mencari maklumat bagi anda**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Ejen mengendalikan pelayar" width="880" /></p>

## Gambaran ringkas

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Sub-ejen serentak" /> **Sub-ejen serentak**: cabang masing-masing, digabungkan selepas disemak | <img src="docs/images/agent-office-en.png" alt="Ejen menyunting Excel" /> **Menyunting dokumen Office**: terus dalam hamparan, setiap perubahan kelihatan sel demi sel |
| <img src="docs/images/providers-en.png" alt="Model dan penyedia" /> **Model dan penyedia**: sambungan berpanduan, Key masuk ke keychain | <img src="docs/images/usage-en.png" alt="Penggunaan dan kos" /> **Penggunaan dan kos**: statistik mengikut hari, model dan perbualan |

## Ciri-ciri

**Ejen**

- Berbilang perbualan dan ruang kerja projek; perbualan boleh menghantar mesej antara satu sama lain untuk bekerjasama
- Sub-ejen: beberapa peranan seperti penyelidikan, pertanyaan pantas dan mengubah kod secara langsung, berjalan serentak di latar belakang, hasilnya dihantar balik secara automatik
- Tugas berjadual: memulakan satu pusingan perbualan secara automatik pada masa yang ditetapkan
- Memori jangka panjang: pilihan peribadi, konvensyen projek dan pengalaman kerja disimpan secara berlapis

**Menulis kod**

- Membaca keseluruhan repositori, mengubah kod, menjalankan build dan ujian, membaca ralat dan terus membaiki
- Editor kod dan terminal terbina dalam (PowerShell, CMD, bash); tugas panjang dijalankan di latar belakang dan memberi tahu anda setelah selesai
- Git: commit, cabang, penyelesaian konflik; setiap perbualan boleh membuka worktree berasingan
- Sub-ejen mengubah kod pada cabang masing-masing yang berasingan; semak diff dahulu, kemudian gabungkan kembali ke ruang kerja
- CI: lihat status dan log kegagalan GitHub Actions, GitLab CI, lalu jalankan semula selepas dibaiki
- Projek jauh SSH: membaca dan menulis fail serta menjalankan arahan di pelayan
- Fail peraturan projek: menulis kod mengikut konvensyen anda; rahsia yang digunakan oleh arahan disalurkan melalui pemboleh ubah persekitaran dan tidak masuk ke dalam perbualan

**Bekerja di komputer anda**

- Fail: baca, tulis dan cari, perubahan boleh dibatalkan
- Pelayar: Ejen mempunyai pelayar latar belakang sendiri dan juga boleh mengendalikan halaman yang sedang anda lihat
- Office: membaca dan menulis terus Word, Excel dan PowerPoint, dengan snapshot versi

**Model**

- Tempatan: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Awan: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, serta mana-mana API yang serasi dengan OpenAI atau Anthropic (termasuk gerbang seperti New API)

- Statistik penggunaan dan kos, menyokong harga berbilang dimensi untuk input, output, cache, pemikiran dan sebagainya

**Sambungan**

- Skill: terbina dalam untuk Word, Excel, PowerPoint, PDF, menulis Skill, menulis pemalam, membuat tema dan lain-lain; boleh juga dipasang dari URL, GitHub atau fail zip
- Pemalam: boleh mempunyai antara muka dan tetingkap sendiri
- MCP: sambungkan mana-mana pelayan MCP
- Tema: anda boleh membuat pek tema sendiri

**Antara muka**

- 15 bahasa antara muka
- Berbilang tetingkap, tema cerah dan gelap

<a id="get-started-in-three-steps"></a>

## Mula dalam tiga langkah

1. **Muat turun dan pasang**: muat turun pakej pemasangan untuk platform anda di [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Sambungkan satu model**: dalam wizard pelancaran pertama, pilih satu penyedia, tampal API Key, dan selepas ujian lulus pilih satu model lalai. Jika menggunakan model tempatan, Key boleh dikosongkan jika perkhidmatan tempatan tidak mengaktifkan pengesahan. Versi Windows mungkin tidak dapat menyambung ke perkhidmatan tempatan buat masa ini; versi Linux dan macOS tidak mempunyai masalah ini.
3. **Berikan ia satu tugas**, contohnya:
   - "Lihat kenapa projek ini gagal dikompil, betulkan dan jelaskan dengan jelas apa yang anda ubah"
   - "Ringkaskan invois PDF dalam folder ini menjadi satu Excel, satu helaian untuk setiap bulan"
   - "Kaji harga tiga pesaing, tulis perbandingan satu halaman, sertakan sumber"

## Pasukan perusahaan? Cuba versi rasmi StablEdge

Versi rasmi StablEdge dikendalikan oleh kami dan **hanya untuk pelanggan perusahaan, tidak terbuka kepada individu**. Selepas perusahaan diaktifkan, ahli boleh terus log masuk: model disambungkan oleh kami dan perusahaan membayar secara berpusat, jadi setiap orang tidak perlu mencari penyedia sendiri atau memohon API Key. Ia juga ada ciri pasukan: memberi tugas kepada pekerja AI, semakan di papan, bekerjasama dengan rakan sekerja, perkongsian pangkalan pengetahuan, panel pentadbir. Pemasangan persendirian dalam perancangan; hubungi kami jika berminat.

<p>
  <a href="https://www.stabledge.com/product/"><b>Ketahui versi rasmi</b></a> ·
  <a href="https://www.stabledge.com/download/">Muat turun</a> ·
  <a href="mailto:support@stabledge.com">Hubungi kami untuk mengaktifkan</a>
</p>

## Platform yang disokong

| Platform | Versi grafik | Versi terminal (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | fail `.zip` dengan `-tui` dalam nama |
| Linux (x64) | `.deb`, `.rpm` | fail `.deb`, `.rpm` dengan `-tui` dalam nama |
| macOS 12+ (cip Apple, Intel) | `.pkg` | belum dikeluarkan |

- Versi grafik menyemak kemas kini secara automatik, dan setiap pakej kemas kini mempunyai pengesahan tandatangan. Versi terminal belum dikemas kini secara automatik; semasa naik taraf, muat turun versi baharu.
- Di Linux, hanya satu daripada dua versi boleh dipasang: grafik atau terminal. Pasang dengan `sudo apt install ./<file>.deb` atau `sudo dnf install ./<file>.rpm`, dependensi akan dipasang secara automatik.
- Pakej Windows masih lagi keluaran sulung 0.4.6; pakej Linux dan macOS lebih baharu dan mengandungi beberapa pembaikan tambahan, lihat [nota keluaran](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- Direktori data dan entri keychain Me adalah berasingan daripada StablEdge Team, jadi kedua-duanya boleh dipasang pada komputer yang sama.

<a id="how-it-works"></a>

## Cara ia berfungsi

```mermaid
flowchart LR
  UI["Antara muka<br/>React"] <--> Host["Hos<br/>Rust · Tauri"]
  Host <--> Agent["Enjin Ejen<br/>Python"]
  Agent --> Core["Teras model<br/>proses tempatan · mh/"]
  Core --> P1["Penyedia awan"]
  Core --> P2["Model tempatan"]
  Host --- KC[("Keychain sistem")]
  Host --- FS[("Fail · Terminal · Pelayar")]
```

- **Hos (Rust)**: semua operasi fail, terminal dan rangkaian melaluinya. Ia mengesahkan laluan, melindungi direktori produk, meluluskan operasi berisiko tinggi dan membaca serta menulis keychain; Ejen tidak boleh memintasnya.
- **Enjin Ejen (Python)**: bertanggungjawab untuk perbualan, panggilan alat, sub-ejen, memori dan pangkalan pengetahuan.
- **Teras model (`mh/`)**: menyatukan antara muka setiap penyedia, dan mengira penggunaan serta kos setiap panggilan. Ia hanya berjalan pada mesin anda; API Key diserahkan oleh hos kepadanya, dan Ejen tidak dapat melihatnya.

## Privasi dan sambungan rangkaian

Me tidak memerlukan akaun. Perbualan, fail, pangkalan pengetahuan dan API Key semuanya kekal di komputer anda.

Me hanya akan menyambung ke tempat-tempat berikut:

| Sambungan | Bila | Apa yang dihantar |
| --- | --- | --- |
| Penyedia model yang anda konfigurasikan | Setiap kali model dipanggil | Kandungan permintaan semasa, dihantar terus kepada penyedia |
| `github.com` (dan pelayan muat turun GitHub) | Menyemak dan memuat turun kemas kini | Tiada apa-apa tentang anda, hanya memuat turun senarai kemas kini, pemberitahuan kemas kini dan pakej pemasang yang bertandatangan |
| `stabledge.cn` | Menyemak dan memuat turun kemas kini; alamat sandaran domestik, hanya disambung apabila GitHub tidak dapat dicapai | Sama seperti github.com, tiada apa-apa tentang anda, hanya memuat turun senarai kemas kini, pemberitahuan kemas kini dan pakej pemasang yang bertandatangan |
| `stats.stabledge.com` | 0.4.6 tidak bersambung; dari versi seterusnya paling banyak sekali sehari | Statistik penggunaan tanpa nama, lihat di bawah |
| `stats.stabledge.com` | 0.4.6 tidak bersambung; dari versi seterusnya hanya apabila anda menghantar maklum balas | Maklum balas yang anda isi, lihat [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | Belum dilancarkan pada 0.4.6 (sebelum itu telefon hanya boleh dipasangkan dalam rangkaian setempat yang sama; selepas dilancarkan tidak perlu naik taraf). Hanya bersambung selepas telefon dipasangkan: semasa memasangkan, atau ketika telefon yang telah dipasangkan sedang bersambung (pada masa itu satu sambungan kawalan dikekalkan). Ciri telefon dihidupkan secara lalai; jika belum pernah memasangkan telefon, ia tidak akan bersambung. | Mesej antara telefon dan komputer, melalui relay yang disulitkan dan tidak menyimpan data |
| Rangkaian setempat anda (masuk) | Selepas telefon dipasangkan, selagi ciri telefon dihidupkan | Mendengar port TLS dalam rangkaian setempat yang hanya boleh digunakan oleh telefon yang telah dipasangkan; menghantar nama komputer dan kandungan perbualan kepada telefon yang telah dipasangkan |

Jika perkhidmatan ini tidak dapat dicapai (tiada rangkaian, rangkaian dalaman terasing), Me boleh digunakan seperti biasa dan tidak melaporkan ralat. Jika anda mahu memutuskan semua sambungan telefon, matikan "Benarkan telefon menyambung" dalam panel "StablEdge Mudah Alih"; semua telefon akan diputuskan serta-merta dan ia berhenti mendengar pada port rangkaian setempat.

Ciri seperti carian web, Skill pihak ketiga, saluran sembang dan pemalam dengan model tempatan hanya menyambung ke alamat yang sepadan apabila anda menggunakannya; senarai penuh ada dalam [PRIVACY.md](PRIVACY.md).

### Statistik penggunaan tanpa nama

**0.4.6 tidak menghantar statistik penggunaan dan tidak mempunyai tetingkap maklum balas; kedua-duanya disediakan mulai versi seterusnya.**

Mulai versi seterusnya, aplikasi menghantar statistik tanpa nama paling banyak sekali sehari, **dihidupkan secara lalai dan tidak boleh dimatikan dalam tetapan**, dan versi yang dikompil sendiri daripada kod sumber juga akan menghantarnya. Kandungannya hanya: nombor pemasangan rawak, bentuk produk, baris build, nombor versi, jenis sistem pengendalian, seni bina pemproses, sumber pakej pemasangan, sama ada ini pelancaran pertama, nombor versi sebelum naik taraf; negara atau wilayah ditukar oleh pelayan daripada alamat rangkaian, dan alamat rangkaian itu terus dibuang.

**Tiada sebarang maklumat peribadi**: tidak mengumpul akaun, e-mel, nombor telefon, nombor peranti, nama komputer, nama pengguna, maklumat perkakasan, fail, laluan, perbualan atau apa-apa sahaja yang anda taip.

Nama protokol dan contoh medan, tempoh penyimpanan, dan cara pelayan di dalam dan di luar negara mengendalikannya, lihat [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Pelan hala tuju

- [x] Versi grafik dan versi terminal untuk Windows dan Linux (0.4.6)
- [x] Versi grafik macOS (0.4.6)
- [ ] Versi terminal macOS
- [ ] Transkripsi suara, penjanaan imej dan video, dengan penyedia anda sendiri (0.4.7)
- [ ] Alat baris arahan berasingan (bukan sama dengan versi terminal)
- [ ] Aplikasi telefon mudah alih (bahagian komputer sudah boleh memasangkan dan menyambung telefon, dihidupkan secara lalai; aplikasi telefon belum dikeluarkan kepada umum)

Jika ada ciri yang anda mahu, selamat datang untuk membuka [Issue](https://github.com/stabledge/stabledge/issues) dan memberitahu kami.

<a id="faq"></a>

## Soalan lazim

**Adakah ini perisian sumber terbuka?**
Ia tergolong dalam [Fair Source](https://fair.io): kod sumber dibuka sepenuhnya, anda boleh menggunakannya, mengubahnya dan mengedarkannya semula dengan bebas, hanya tidak boleh menggunakannya untuk membina produk atau perkhidmatan komersial yang bersaing dengan kami. Dua tahun selepas setiap versi dikeluarkan, versi itu secara automatik bertukar kepada Apache-2.0, pada ketika itu ia adalah lesen sumber terbuka standard.

**Bolehkah digunakan dalam syarikat? Perlu bayar?**
Boleh, dan percuma. Penggunaan dalaman syarikat dibenarkan secara jelas oleh lesen.

**Perlu mendaftar akaun?**
Tidak perlu. Me tidak mempunyai sistem akaun; pasang, sambungkan model dan boleh guna.

**Bolehkah digunakan sepenuhnya di luar talian?**
Apabila menggunakan model tempatan (Ollama, vLLM dan lain-lain), perbualan tidak memerlukan internet. Hanya pemeriksaan kemas kini memerlukan internet; 0.4.6 tidak menghantar statistik penggunaan, mulai versi seterusnya statistik juga akan dihantar apabila dalam talian.

**Adakah API Key selamat?**
Key disimpan secara lalai dalam stor kredensial sistem pengendalian, tidak ditulis ke fail konfigurasi, dan tidak akan masuk ke dalam konteks model. Satu Key hanya dihantar ke alamat yang anda sahkan semasa menyimpannya. Tetapi ini bukan pengasingan keras: program yang berjalan sebagai identiti anda pada mesin, termasuk arahan yang dijalankan oleh Ejen, secara teori boleh membacanya. Jika versi terminal Linux (termasuk mod tanpa tetingkap) tidak menemui keychain yang tersedia, atau jika sesi log masuk Windows tiada set kredensial (contohnya sesetengah sesi SSH atau WinRM), Key akan disimpan sebaliknya dalam fail tempatan yang tidak disulitkan; versi terminal akan memberitahu anda, lihat [PRIVACY.md](PRIVACY.md).

**Bolehkah dipasang pada komputer yang sama dengan versi Team?**
Boleh, data kedua-duanya berasingan sepenuhnya.

## Lesen

StablEdge Me menggunakan lesen [Functional Source License 1.1 (ALv2 Future License)](LICENSE).

- Anda boleh menggunakan, menyalin, mengubah suai dan mengedarkan semula untuk apa-apa tujuan, **satu-satunya pengecualian ialah penggunaan bersaing**: menyediakannya, atau sesuatu yang mempunyai fungsi pada dasarnya sama, kepada orang lain sebagai produk atau perkhidmatan komersial.
- Penggunaan sendiri, penggunaan dalam syarikat, pengajaran dan penyelidikan bukan komersial, serta perkhidmatan profesional untuk pemegang lesen semuanya dibenarkan secara jelas.
- **Dua tahun selepas setiap versi dikeluarkan, versi itu juga disediakan di bawah [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, dan had di atas tidak lagi terpakai.

Fail pihak ketiga dalam repositori (seperti FFmpeg, fon, ikon, kod pihak ketiga yang diubah suai) dilesenkan di bawah lesen masing-masing, FSL tidak terpakai dan ia juga tidak akan bertukar kepada Apache-2.0; senarai ada dalam [NOTICE](NOTICE).

Nama dan Logo "StablEdge", "StablEdge Me" dan "稳定岛" adalah tanda dagangan dan tidak termasuk dalam skop lesen di atas. Versi yang diubah suai boleh terus menggunakan nama dan ikon StablEdge dengan syarat: menyatakan "Diubah suai berdasarkan StablEdge Me, bukan versi rasmi" di halaman About, halaman muat turun atau halaman kedai, dan nota keluaran, menulis nama pengubah, memaut kembali ke repositori ini, dan tidak menggelar diri sebagai versi rasmi. Syarat penuh ada dalam [TRADEMARKS.md](TRADEMARKS.md).

## Menyumbang

Selamat datang untuk menghantar Issue, langkah pembiakan dan perbincangan reka bentuk. Pada masa ini **PR belum diterima**: ia hanya akan dibuka selepas perjanjian lesen penyumbang (CLA) berkuat kuasa. Lihat [CONTRIBUTING.md](CONTRIBUTING.md).

Jika anda menemui masalah keselamatan, sila laporkan secara sulit mengikut [SECURITY.md](SECURITY.md), jangan buka Issue awam.

## Hubungi kami

<img src="docs/images/wechat-qr.png" alt="Kod QR WeChat" width="180" align="right" />

- Laman web: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: imbas kod QR di sebelah kanan untuk menambah rakan
- E-mel: [iout@live.com](mailto:iout@live.com)
- Soalan dan cadangan: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Trend Star

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Graf trend Star" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Penghargaan

StablEdge Me berdiri di atas bahu projek-projek ini: [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
