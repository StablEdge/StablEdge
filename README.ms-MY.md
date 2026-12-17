<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: ejen AI yang benar-benar menyiapkan kerja di komputer anda" width="880" />
</p>

<p align="center">
  Guna model anda sendiri untuk menulis kod, membaiki pepijat dan menjalankan ujian, serta mengurus fail, pelayar dan dokumen Office; bahagikan kerja besar kepada pasukan sub-ejen yang membuka cabang masing-masing dan bekerja serentak.<br/>
  Tiada akaun. Data anda tidak pernah melalui pelayan kami.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Keluaran" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="Lesen" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platform" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Bahasa" src="https://img.shields.io/badge/UI%20languages-15-green">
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

**Model anda, mesin anda.**
Sambungkan OpenAI, Anthropic, DeepSeek, Qwen, Kimi dan penyedia lain, mana-mana API serasi OpenAI atau Anthropic, atau model tempatan melalui Ollama, vLLM dan LM Studio. Teras model berjalan sebagai proses tempatan bersama aplikasi dan menghantar permintaan terus kepada penyedia. Kunci API disimpan dalam stor kredensial sistem anda dan ia tidak pernah masuk ke konteks model. Setiap kunci hanya dihantar ke alamat ia disimpan; jika alamat itu berubah, anda akan ditanya dahulu.

**Menulis kod seperti mempunyai pasukan kejuruteraan.**
Ejen membaca keseluruhan repositori dahulu sebelum bertindak: ia mengubah kod, menjalankan build dan ujian, membaca ralat dan terus membaiki sehingga lulus. Ia mempunyai editor kod dan terminal terbina dalam; commit, cabang dan penyelesaian konflik Git juga boleh dilakukan; setiap perbualan boleh membuka worktree sendiri tanpa menyentuh perubahan anda yang sedang berjalan. Jika GitHub Actions atau GitLab CI gagal, ia membaca log kegagalan, membaikinya dan menjalankan semula. Ia juga boleh bekerja pada pelayan jauh melalui SSH. Letakkan fail peraturan dalam projek dan ia akan menulis kod mengikut konvensyen pasukan anda.

**Bukan sekadar kod.**
Fail, pelayar serta fail Word, Excel dan PowerPoint juga boleh disunting terus. Setiap perubahan direkodkan mengikut perbualan dan boleh dibatalkan sepenuhnya atau sebahagiannya. Tindakan berisiko meminta kebenaran anda dahulu.

**Satu ejen, satu pasukan penuh.**
Bahagikan kerja besar kepada sub-ejen yang berjalan serentak. Penyelidik bekerja secara baca sahaja dan menulis laporan. Pembina mengubah kod pada cabang git terasing mereka sendiri, jadi mereka tidak pernah menimpa satu sama lain, dan kerja mereka digabungkan kembali ke ruang kerja anda selepas semakan.

**Ia memanjangkan dirinya sendiri.**
Skill, pemalam dan pelayan MCP semuanya disokong. Ejen boleh menulis pemalam atau skill baharu untuk anda. Perubahan kod hanya dimuatkan selepas anda meluluskannya, dan anda boleh kembali ke versi sebelumnya pada bila-bila masa.

**Ia ingat, dan ia mencari.**
Pangkalan pengetahuan tempatan mengindeks dokumen anda tanpa memuat naiknya. Memori jangka panjang menyimpan pilihan dan konvensyen projek anda. Perbualan boleh dicari sepenuhnya dan boleh berjalan mengikut jadual.

**Di luar meja pun boleh.**
Kawal komputer anda di rumah melalui saluran IM.

**Tahu berapa anda belanja.**
Token dan kos mengikut hari, model dan perbualan. Masukkan harga sendiri, atau biarkan ejen mengisinya daripada senarai harga rasmi penyedia.

## Demo

**Pelancaran pertama: sambungkan model dan mula bersembang**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Menyambungkan model pada pelancaran pertama" width="880" /></p>

**Sub-ejen mengubah kod serentak pada cabang masing-masing, digabungkan selepas semakan**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-ejen bekerja serentak" width="880" /></p>

**Tukar folder PDF invois menjadi ringkasan Excel dengan satu ayat**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Invois diringkaskan ke dalam Excel" width="880" /></p>

**Dalam mod penciptaan pemalam, ejen menulis pemalam untuk dirinya sendiri, dimuatkan hanya selepas anda meluluskan**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Ejen sedang menulis pemalam" width="880" /></p>

**Ejen mengendalikan pelayar untuk mencari maklumat untuk anda**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Ejen sedang mengendalikan pelayar" width="880" /></p>

## Gambaran ringkas

|                                                                                                                                            |                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Sub-ejen serentak" /> **Sub-ejen serentak**: cabang berasingan, digabungkan selepas semakan   | <img src="docs/images/agent-office-en.png" alt="Ejen menyunting Excel" /> **Suntingan Office**: perubahan dibuat terus dalam hamparan, sel demi sel |
| <img src="docs/images/providers-en.png" alt="Model dan penyedia" /> **Model dan penyedia**: persediaan berpanduan, kunci masuk ke keychain | <img src="docs/images/usage-en.png" alt="Penggunaan dan kos" /> **Penggunaan dan kos**: mengikut hari, model dan perbualan                          |

## Ciri-ciri

**Ejen**

- Berbilang perbualan dan ruang kerja projek; perbualan boleh menghantar mesej antara satu sama lain untuk bekerjasama
- Sub-ejen untuk penyelidikan, carian pantas dan perubahan kod secara langsung, berjalan di latar belakang secara serentak dan melaporkan kembali secara automatik
- Tugas berjadual yang memulakan perbualan pada masa yang ditetapkan
- Memori jangka panjang untuk pilihan peribadi, konvensyen projek dan pengajaran yang dipelajari

**Pengekodan**

- Membaca keseluruhan repositori, mengubah kod, menjalankan build dan ujian, serta terus membaiki sehingga ralat hilang
- Editor kod dan terminal terbina dalam (PowerShell, CMD, bash); kerja panjang berjalan di latar belakang dan memberitahu anda apabila selesai
- Git: commit, cabang dan penyelesaian konflik; setiap perbualan boleh membuka worktree sendiri
- Sub-ejen mengubah kod pada cabang masing-masing; semak diff kemudian gabungkan kembali ke ruang kerja anda
- CI: semak status dan log kegagalan GitHub Actions dan GitLab CI, kemudian jalankan semula selepas dibaiki
- Projek jauh melalui SSH: baca dan tulis fail serta jalankan arahan pada pelayan
- Fail peraturan projek: kod mengikut konvensyen anda; rahsia untuk arahan datang daripada pemboleh ubah persekitaran dan tidak masuk ke perbualan

**Bekerja di komputer anda**

- Fail: baca, tulis dan cari, dengan batal
- Pelayar: ejen mempunyai pelayar latar belakang sendiri dan juga boleh bekerja pada halaman yang anda sedang lihat
- Office: baca dan sunting fail Word, Excel dan PowerPoint secara langsung, dengan snapshot versi

**Model**

- Tempatan: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Awan: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, serta mana-mana API serasi OpenAI atau Anthropic (termasuk gerbang seperti New API)

- Penjejakan penggunaan dan kos dengan harga input, output, cache dan penaakulan dikira berasingan

**Sambungan**

- Skill: skill terbina dalam untuk Word, Excel, PowerPoint, PDF, menulis skill, menulis pemalam dan membuat tema; pasang lebih banyak daripada URL, GitHub atau fail zip
- Pemalam, yang boleh mempunyai UI dan tetingkap sendiri
- MCP: sambungkan mana-mana pelayan MCP
- Tema: bina pek tema anda sendiri

**Antara muka**

- 15 bahasa UI
- Berbilang tetingkap, tema cerah dan gelap

<a id="get-started-in-three-steps"></a>

## Mula dalam tiga langkah

1. **Pasang**: muat turun pakej untuk platform anda daripada [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Sambungkan model**: dalam wizard pelancaran pertama, pilih penyedia, tampal kunci API anda, jalankan ujian dan pilih model lalai. Model tempatan tidak perlukan kunci.
3. **Beri ia satu tugasan**, contohnya:
   - "Cari sebab projek ini tidak boleh dibina, betulkannya, dan terangkan apa yang anda ubah."
   - "Ringkaskan PDF invois dalam folder ini menjadi satu fail Excel, satu helaian setiap bulan."
   - "Kaji harga tiga pesaing ini dan tulis perbandingan satu halaman dengan sumber."

## Tak mahu sediakan model sendiri? Cuba StablEdge

StablEdge ialah edisi yang kami jalankan untuk anda, **tersedia untuk perniagaan dan individu**. Daftar dan mula bekerja: model sudah disambungkan dan dibilkan mengikut penggunaan, jadi tiada penyedia untuk dipilih dan tiada kunci API untuk diurus. Ia juga mempunyai ciri pasukan: tugaskan kerja kepada pekerja AI, semak mereka di papan, bekerjasama dengan rakan sekerja dan kongsi pangkalan pengetahuan. Syarikat juga boleh menggunakannya secara peribadi.

<p>
  <a href="https://www.stabledge.com/download/"><b>Muat turun StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">Lihat apa yang boleh dilakukannya</a> ·
  <a href="https://www.stabledge.com/pricing/">Harga</a>
</p>

## Platform

| Platform                     | Pakej                         | Tersedia sejak               |
| ---------------------------- | ----------------------------- | ---------------------------- |
| Windows 10 / 11 (x64)        | `.exe`                        | 0.4.6                        |
| Linux (x64)                  | `.deb`, `.rpm`                | 0.4.6                        |
| macOS (Apple silicon, Intel) | `.dmg`                        | ditambah pada 0.4.6 kemudian |
| Hanya terminal (TUI)         | fail dengan `-tui` dalam nama | keluaran kemudian            |

Aplikasi desktop menyemak kemas kini secara automatik, dan setiap kemas kini disahkan tandatangan. Me menyimpan direktori data dan entri keychain secara berasingan daripada StablEdge Team, jadi kedua-duanya boleh dipasang pada komputer yang sama.

<a id="how-it-works"></a>

## Cara ia berfungsi

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["Hos<br/>Rust · Tauri"]
  Host <--> Agent["Enjin ejen<br/>Python"]
  Agent --> Core["Teras model<br/>proses tempatan · mh/"]
  Core --> P1["Penyedia awan"]
  Core --> P2["Model tempatan"]
  Host --- KC[("Keychain sistem")]
  Host --- FS[("Fail · terminal · pelayar")]
```

- **Hos (Rust)**: setiap operasi fail, terminal dan rangkaian melaluinya. Ia mengesahkan laluan, melindungi direktori aplikasi sendiri, meletakkan tindakan berisiko di belakang kelulusan anda dan mengurus keychain. Ejen tidak boleh memintasnya.
- **Enjin ejen (Python)**: perbualan, panggilan alat, sub-ejen, memori dan pangkalan pengetahuan.
- **Teras model (`mh/`)**: satu antara muka merangkumi semua penyedia, serta penggunaan dan kos bagi setiap panggilan. Ia berjalan hanya pada mesin anda; hos memberikannya kunci API, dan ejen tidak pernah melihatnya.

## Privasi dan akses rangkaian

Me tidak perlukan akaun. Perbualan, fail, pangkalan pengetahuan dan kunci API anda kekal di komputer anda.

Me hanya menyambung kepada:

| Di mana                                      | Bila                                                                                                                                                                                                                                                                                                                                                                                                                                         | Apa yang dihantar                                                                                                                                                            |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Penyedia model yang anda konfigurasikan      | Setiap panggilan model                                                                                                                                                                                                                                                                                                                                                                                                                       | Permintaan itu, dihantar terus kepada penyedia                                                                                                                               |
| `github.com` (dan pelayan muat turun GitHub) | Semakan dan muat turun kemas kini                                                                                                                                                                                                                                                                                                                                                                                                            | Tiada apa-apa tentang anda; ia hanya memuat turun manifes kemas kini, notis kemas kini dan pemasang bertandatangan                                                           |
| `stabledge.cn`                               | Semakan dan muat turun kemas kini; cermin untuk tanah besar China, digunakan hanya apabila GitHub tidak dapat dicapai                                                                                                                                                                                                                                                                                                                        | Sama seperti github.com: tiada apa-apa tentang anda; ia hanya memuat turun manifes kemas kini, notis kemas kini dan pemasang bertandatangan                                  |
| `stats.stabledge.com`                        | Tiada dalam 0.4.6. Dari versi seterusnya: paling banyak sekali sehari                                                                                                                                                                                                                                                                                                                                                                        | Statistik penggunaan tanpa nama, lihat di bawah                                                                                                                              |
| `stats.stabledge.com`                        | Tiada dalam 0.4.6. Dari versi seterusnya: hanya apabila anda menghantar maklum balas                                                                                                                                                                                                                                                                                                                                                         | Maklum balas yang anda tulis, lihat [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                                                          |
| `relay.stabledge.com`                        | Belum beroperasi dalam 0.4.6 (sehingga itu, telefon hanya boleh dipasangkan dalam rangkaian setempat yang sama; tiada naik taraf diperlukan apabila ia beroperasi). Hanya selepas anda memasangkan telefon: semasa pemasangan, atau semasa telefon yang dipasangkan disambungkan (aplikasi kemudian mengekalkan satu sambungan kawalan). Ciri telefon dihidupkan secara lalai; tiada apa-apa disambungkan sehingga anda memasangkan telefon. | Mesej antara telefon dan komputer anda, melalui relay tersulit yang tidak menyimpan data                                                                                     |
| Rangkaian setempat anda (masuk)              | Selepas anda memasangkan telefon, selagi ciri telefon dihidupkan                                                                                                                                                                                                                                                                                                                                                                             | Aplikasi mendengar pada port TLS yang hanya boleh digunakan oleh telefon yang dipasangkan, dan menghantar nama komputer serta perbualan anda kepada telefon yang dipasangkan |

Jika mana-mana perkhidmatan ini tidak dapat dicapai (luar talian, rangkaian terasing), Me terus berfungsi dan tidak menunjukkan ralat. Untuk memutuskan semua sambungan telefon, matikan "Benarkan telefon menyambung" dalam panel "StablEdge Mudah Alih". Semua telefon akan diputuskan serta-merta dan aplikasi berhenti mendengar pada port rangkaian setempat.

Ciri seperti carian web, skill pihak ketiga, saluran sembang dan pemalam dengan model tempatan hanya menyambung ke alamat masing-masing apabila anda menggunakannya. Senarai penuh ada dalam [PRIVACY.md](PRIVACY.md).

### Statistik penggunaan tanpa nama

**StablEdge Me 0.4.6 tidak menghantar statistik penggunaan dan tiada tetingkap maklum balas. Kedua-duanya akan datang dalam versi seterusnya.**

Dari versi seterusnya, aplikasi menghantar paling banyak satu ping tanpa nama sehari. **Ia dihidupkan secara lalai dan tidak boleh dimatikan dalam Settings**; binaan yang anda kompil sendiri juga menghantarnya. Ia hanya mengandungi: ID pemasangan rawak, produk, baris binaan, versi, jenis sistem pengendalian, seni bina pemproses, sumber pakej, sama ada ini pelancaran pertama, dan versi sebelumnya sejurus selepas naik taraf. Pelayan memperoleh negara atau wilayah daripada alamat rangkaian dan kemudian membuang alamat itu.

**Tiada data peribadi**: tiada akaun, alamat e-mel, nombor telefon, ID peranti, nama komputer atau pengguna, pengecam perkakasan, fail, laluan, perbualan atau apa sahaja yang anda taip.

Nama medan protokol dan contoh, tempoh simpanan, dan cara pelayan di dalam dan di luar China mengendalikan data: lihat [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Pelan hala tuju

- [x] Aplikasi desktop Windows dan Linux (0.4.6)
- [ ] Aplikasi desktop macOS (ditambah pada 0.4.6)
- [ ] Pertuturan ke teks, penjanaan imej dan video dengan penyedia anda sendiri (0.4.7)
- [ ] Alat baris arahan `seme`
- [ ] TUI khusus terminal
- [ ] Aplikasi rakan mudah alih (aplikasi desktop sudah boleh memasangkan dan menyambungkan telefon, dan dihidupkan secara lalai; aplikasi telefon belum dikeluarkan kepada umum)

Ada yang tiada? Beritahu kami dalam [issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Soalan lazim

**Adakah ini sumber terbuka?**
Ia ialah [Fair Source](https://fair.io): sumbernya terbuka sepenuhnya dan anda boleh menggunakannya, mengubah suainya dan mengedarkannya semula dengan bebas, selagi anda tidak menggunakannya untuk membina produk atau perkhidmatan komersial yang bersaing. Dua tahun selepas setiap keluaran, keluaran itu secara automatik menjadi Apache-2.0, lesen sumber terbuka standard.

**Boleh saya guna di tempat kerja? Ada kos?**
Boleh, dan ia percuma. Penggunaan dalaman dalam syarikat dibenarkan secara jelas oleh lesen.

**Perlukah akaun?**
Tidak. Me tiada akaun; pasang, sambungkan model, dan mula.

**Boleh ia berjalan sepenuhnya luar talian?**
Dengan model tempatan (Ollama, vLLM dan sebagainya), perbualan tidak perlukan internet. Hanya semakan kemas kini perlukan internet; 0.4.6 tidak menghantar statistik penggunaan, dan dari versi seterusnya ia juga dihantar semasa anda dalam talian.

**Adakah kunci API saya selamat?**
Kunci disimpan dalam stor kredensial sistem pengendalian anda, tidak pernah dalam fail konfigurasi, dan ia tidak pernah masuk ke konteks model. Setiap kunci hanya dihantar ke alamat yang anda sahkan semasa menyimpannya. Tetapi ini bukan pengasingan ketat: program yang berjalan sebagai pengguna anda, termasuk arahan yang dijalankan oleh ejen, secara teori boleh membaca stor kredensial. Apabila menggunakan Me melalui SSH atau WinRM, kunci kembali disimpan dalam fail teks biasa; lihat [PRIVACY.md](PRIVACY.md).

**Boleh saya pasang bersama StablEdge Team?**
Boleh. Data mereka disimpan berasingan sepenuhnya.

## Lesen

StablEdge Me dilesenkan di bawah [Functional Source License 1.1, ALv2 Future License](LICENSE).

- Anda boleh menggunakan, menyalin, mengubah suai dan mengedarkannya semula untuk sebarang tujuan **kecuali Penggunaan Bersaing (Competing Use)**: menawarkannya, atau sesuatu yang hampir sama, kepada orang lain sebagai produk atau perkhidmatan komersial.
- Penggunaan peribadi, penggunaan dalaman dalam syarikat anda, pendidikan dan penyelidikan bukan komersial, serta perkhidmatan profesional untuk pemegang lesen dibenarkan secara jelas.
- **Dua tahun selepas setiap keluaran, keluaran itu juga tersedia di bawah [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, tanpa sekatan di atas.

Fail pihak ketiga dalam repositori ini (seperti FFmpeg, fon, ikon dan kod pihak ketiga yang diubah suai) tertakluk kepada lesen masing-masing. FSL tidak terpakai kepadanya, dan ia tidak bertukar kepada Apache-2.0. Senarai ada dalam [NOTICE](NOTICE).

"StablEdge", "StablEdge Me", "稳定岛" dan logo ialah tanda dagangan dan tidak diliputi oleh lesen ini. Binaan yang diubah suai boleh mengekalkan nama dan ikon StablEdge jika halaman About, halaman muat turun atau gedung dan nota keluaran menyatakan "Diubah suai daripada StablEdge Me — bukan binaan rasmi" (Modified from StablEdge Me — not an official build), menyebut siapa yang membuat perubahan, memaut kembali ke repositori ini dan tidak menggelar dirinya rasmi. Lihat syarat penuh dalam [TRADEMARKS.md](TRADEMARKS.md).

## Menyumbang

Isu, contoh pembiakan dan perbincangan reka bentuk dialu-alukan. **Permintaan tarik (pull request) belum diterima**; ia akan dibuka setelah Perjanjian Lesen Penyumbang (CLA) kami berkuat kuasa. Lihat [CONTRIBUTING.md](CONTRIBUTING.md).

Untuk melaporkan isu keselamatan, ikut [SECURITY.md](SECURITY.md). Sila jangan buka isu awam.

## Hubungi

<img src="docs/images/wechat-qr.png" alt="Kod QR WeChat" width="180" align="right" />

- Laman web: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: imbas kod QR di sebelah kanan
- E-mel: [iout@live.com](mailto:iout@live.com)
- Pepijat dan idea: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Sejarah bintang

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Carta sejarah bintang" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Penghargaan

StablEdge Me berdiri di atas bahu [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) dan [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
