<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me：真正在你電腦上把工作做完的 AI 代理" width="880" />
</p>

<p align="center">
  用自己的模型寫程式、修 bug、跑測試，也可以處理檔案、瀏覽器和 Office 文件；大型工作分給一隊子代理，各自開分支並行處理。<br/>
  毋須帳戶。你的資料不會經過我們的伺服器。
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <b>繁體中文（香港）</b> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-zh.png" alt="StablEdge Me 主視窗" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>官方網站</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>下載</b></a> ·
  <a href="#get-started-in-three-steps">開始使用</a> ·
  <a href="#how-it-works">運作方式</a> ·
  <a href="#faq">常見問題</a> ·
  <a href="CONTRIBUTING.md">參與貢獻</a>
</p>

## 為什麼選擇 StablEdge Me

**你的模型，你的電腦。**
連接 OpenAI、Anthropic、DeepSeek、Qwen、Kimi 等服務商、任何相容 OpenAI 或 Anthropic 的 API，或透過 Ollama、vLLM、LM Studio 使用本機模型。模型核心與應用程式一同以本機程序執行，請求直接送到服務商。API 金鑰存放在系統憑證庫內，不會進入模型上下文。每條金鑰只會送往當初儲存時指定的地址；地址若有變更，會先詢問你。

**寫程式，像帶一個工程小組。**
代理會先讀懂整個儲存庫再動手：改程式碼、跑建置和測試、看錯誤接著修，直到通過。內建程式編輯器和終端機；Git 提交、分支、解衝突都能做；每個對話可以開自己的 worktree，不會動到你手上的改動。GitHub Actions、GitLab CI 掛了，它可以讀失敗日誌、修好、重跑。也可以透過 SSH 到遠端伺服器上做事。在項目裡放一份規則檔案，它就會照你團隊的慣例寫程式。

**不只寫程式。**
檔案、瀏覽器、Word、Excel、PowerPoint 也可以直接改。每一處改動都按對話記錄下來，可以整項或部分還原。有風險的操作會先請你批准。

**一個代理，一整支團隊。**
把大型工作分給並行運作的子代理。研究子代理只讀不寫，負責撰寫報告；開發子代理在各自獨立的 git 分支上修改程式碼，彼此不會互相覆蓋，審查後再合併回你的工作區。

**它可以自我擴充。**
支援技能、外掛程式和 MCP 伺服器。代理可以為你編寫新的外掛程式或技能。程式改動要你批准後才會載入，隨時可以退回上一個版本。

**會記住，也找得到。**
本機知識庫為你的文件建立索引，不會上載。長期記憶記住你的偏好和項目慣例。對話可以完整搜尋，亦可排定時間執行。

**不在電腦前也可以用。**
透過 IM 頻道操控家中的電腦。

**花費多少，一清二楚。**
按日期、模型和對話統計 token 與費用。價格可以自行填寫，也可以讓代理按服務商官方價目表自動填入。

## 示範

**首次啟動：連接模型，開始對話**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="首次啟動時連接模型" width="880" /></p>

**子代理在各自的分支上並行修改程式碼，審查後合併**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="子代理並行工作" width="880" /></p>

**用一句話把整個資料夾的發票 PDF 變成 Excel 彙總表**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="發票彙總成 Excel" width="880" /></p>

**在建立外掛程式模式下，代理為自己編寫外掛程式，批准後才會載入**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="代理正在編寫外掛程式" width="880" /></p>

**代理操作瀏覽器替你查資料**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="代理正在操作瀏覽器" width="880" /></p>

## 一眼看清

|                                                                                                            |                                                                                                            |
| ---------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="並行子代理" /> **並行子代理**：各自獨立分支，審查後合併       | <img src="docs/images/agent-office-en.png" alt="代理編輯 Excel" /> **Office 編輯**：直接在試算表內逐格修改 |
| <img src="docs/images/providers-en.png" alt="模型與服務商" /> **模型與服務商**：引導式設定，金鑰存進鑰匙圈 | <img src="docs/images/usage-en.png" alt="用量與費用" /> **用量與費用**：按日期、模型和對話統計             |

## 功能

**代理**

- 多個對話與項目工作區；對話之間可以互傳訊息協作
- 子代理負責研究、快速查證和實際修改程式碼，在背景並行工作並自動回報
- 排程任務，在指定時間開啟對話
- 長期記憶，記住個人偏好、項目慣例和學到的經驗

**寫程式**

- 讀懂整個儲存庫、改程式碼、跑建置和測試，看錯誤接著修
- 內建程式編輯器和終端機（PowerShell、CMD、bash），長時間任務在背景執行，完成後通知
- Git：提交、分支、解衝突；每個對話可以開獨立的 worktree
- 子代理各自在獨立分支上改，審過 diff 再合併回工作區
- CI：查看 GitHub Actions、GitLab CI 的狀態和失敗日誌，修好後重跑
- SSH 遠端項目：在伺服器上讀寫檔案、執行指令
- 項目規則檔案：照你的慣例寫程式；指令要用的密鑰走環境變數，不進對話

**操作你的電腦**

- 檔案：讀取、寫入和搜尋，可還原
- 瀏覽器：代理有自己專用的背景瀏覽器，也可以操作你正在查看的頁面
- Office：直接讀取和編輯 Word、Excel、PowerPoint 檔案，附版本快照

**模型**

- 本機：Ollama、LM Studio、vLLM、llama.cpp、Xinference、LocalAI
- 雲端：OpenAI、Anthropic、DeepSeek、Qwen、Kimi、Zhipu、Doubao、MiniMax、OpenRouter，以及任何相容 OpenAI 或 Anthropic 的 API（包括 New API 這類閘道）

- 追蹤用量與費用，輸入、輸出、快取和推理分開計價

**擴充**

- 技能：內建 Word、Excel、PowerPoint、PDF、寫作技能、開發外掛程式和製作主題的技能；可從 URL、GitHub 或 zip 檔安裝更多
- 外掛程式，可以有獨立的介面和視窗
- MCP：連接任何 MCP 伺服器
- 主題：建立自己的主題包

**介面**

- 15 種介面語言
- 多視窗、淺色與深色主題

<a id="get-started-in-three-steps"></a>

## 三步開始

1. **安裝**：從 [Releases](https://github.com/stabledge/stabledge/releases/latest) 下載適合你平台的安裝檔案。
2. **連接模型**：在首次啟動精靈中選擇服務商、貼上 API 金鑰、執行測試，再選擇一個預設模型。本機模型不需要金鑰。
3. **派一項工作給它**，例如：
   - 「找出這個項目為何編譯失敗，修好它，並說明你改了什麼。」
   - 「把這個資料夾內的發票 PDF 整理成一份 Excel 檔案，每個月一個工作表。」
   - 「研究這三家競爭對手的定價，撰寫一份附來源的一頁比較。」

## 不想自己設定模型？試試 StablEdge

StablEdge 是由我們為你營運的版本，**企業和個人都可以使用**。註冊後即可開始工作：模型已經接好，按用量收費，毋須挑選服務商，也毋須管理 API 金鑰。它還設有團隊功能：把任務分派給 AI 員工、在看板上審查、與同事協作、共用知識庫。企業也可以私有化部署。

<p>
  <a href="https://www.stabledge.com/download/"><b>下載 StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">看看它有什麼功能</a> ·
  <a href="https://www.stabledge.com/pricing/">價格方案</a>
</p>

## 平台

| 平台                         | 安裝檔案             | 開始提供       |
| ---------------------------- | -------------------- | -------------- |
| Windows 10 / 11 (x64)        | `.exe`               | 0.4.6          |
| Linux (x64)                  | `.deb`, `.rpm`       | 0.4.6          |
| macOS (Apple silicon, Intel) | `.dmg`               | 之後加入 0.4.6 |
| 純終端機（TUI）              | 檔名含 `-tui` 的檔案 | 後續版本       |

桌面應用程式會自動檢查更新，每次更新都經簽署驗證。Me 的資料目錄和鑰匙圈項目與 StablEdge Team 分開存放，所以兩者可以安裝在同一部電腦上。

<a id="how-it-works"></a>

## 運作方式

```mermaid
flowchart LR
  UI["介面<br/>React"] <--> Host["主機<br/>Rust · Tauri"]
  Host <--> Agent["代理引擎<br/>Python"]
  Agent --> Core["模型核心<br/>本機程序 · mh/"]
  Core --> P1["雲端服務商"]
  Core --> P2["本機模型"]
  Host --- KC[("系統鑰匙圈")]
  Host --- FS[("檔案 · 終端機 · 瀏覽器")]
```

- **主機（Rust）**：所有檔案、終端機和網絡操作都經過它。它會驗證路徑、保護應用程式自己的目錄、把有風險的操作擋在你的批准之後，並管理鑰匙圈。代理無法繞過它。
- **代理引擎（Python）**：對話、工具呼叫、子代理、記憶和知識庫。
- **模型核心（`mh/`）**：所有服務商共用同一套介面，每次呼叫的用量和費用亦由它統計。它只在你自己的機器上執行；主機把 API 金鑰交給它，代理不會看到。

## 私隱與網絡存取

Me 不需要帳戶。你的對話、檔案、知識庫和 API 金鑰都留在自己的電腦上。

Me 只會連接：

| 位置                                     | 時機                                                                                                                                                                                           | 傳送的內容                                                                                   |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| 你設定的模型服務商                       | 每次模型呼叫                                                                                                                                                                                   | 該次請求，直接送往服務商                                                                     |
| `github.com`（以及 GitHub 的下載伺服器） | 檢查更新與下載                                                                                                                                                                                 | 不會傳送任何關於你的資料；只會下載更新資訊檔、更新通知和已簽署的安裝程式                     |
| `stabledge.cn`                           | 檢查更新與下載；中國內地鏡像，GitHub 連不上時才會連接                                                                                                                                          | 與 github.com 相同：不會傳送任何關於你的資料；只會下載更新資訊檔、更新通知和已簽署的安裝程式 |
| `stats.stabledge.com`                    | 0.4.6 不會。由下一個版本起：每日最多一次                                                                                                                                                       | 匿名使用統計，見下文                                                                         |
| `stats.stabledge.com`                    | 0.4.6 不會。由下一個版本起：只有你提交意見回饋時                                                                                                                                               | 你撰寫的意見回饋，見 [PRIVACY.md](PRIVACY.md#feedback-window-notice)                         |
| `relay.stabledge.com`                    | 0.4.6 時尚未上線（在此之前手機只能在同一區域網絡內配對，上線後毋須升級）。配對手機後才會連：配對時，或已配對的手機連線時（此時會保持一條控制連線）。手機功能預設開啟，沒有配對過手機就不會連。 | 手機與電腦之間的訊息，經不保留資料的加密中繼傳送                                             |
| 你所在的區域網絡（入站）                 | 配對手機後，只要手機功能開著                                                                                                                                                                   | 在區域網絡上監聽一個只有已配對手機能用的 TLS 連接埠；會把電腦名稱和對話內容傳給已配對的手機  |

如果以上任何服務無法連接（離線、隔離網絡），Me 仍會繼續運作，也不會顯示錯誤。想切斷所有手機連接，在「StablEdge 手機」面板裡關掉「允許手機連接」，會立即中斷所有手機連接，並停止監聽區域網絡連接埠。

網絡搜尋、第三方技能、聊天頻道、搭配本機模型的外掛程式等功能，只在你用到時才會連線到各自的地址，完整清單見 [PRIVACY.md](PRIVACY.md)。

### 匿名使用統計

**StablEdge Me 0.4.6 不會傳送使用統計，也沒有意見回饋視窗。兩者都會在下一個版本加入。**

由下一個版本起，應用程式每日最多送出一次匿名 ping。**此功能預設開啟，且無法在設定中關閉**；你自己編譯的版本也一樣會送出。內容只有：隨機的安裝 ID、產品、版本線、版本號、作業系統類型、處理器架構、安裝來源、是否為首次啟動，以及升級後的前一個版本。伺服器會從網絡地址推斷國家或地區，然後便丟棄該地址。

**不含任何個人資料**：沒有帳戶、電郵地址、電話號碼、裝置 ID、電腦或用戶名稱、硬件識別碼、檔案、路徑、對話，也沒有你輸入的任何內容。

通訊協定欄位名稱與範例、資料保留方式，以及中國境內與境外伺服器如何處理資料：見 [PRIVACY.md](PRIVACY.md#usage-statistics-fields)。

## 路線圖

- [x] Windows 和 Linux 桌面應用程式（0.4.6）
- [ ] macOS 桌面應用程式（之後加入 0.4.6）
- [ ] 用自己的服務商進行語音轉文字、圖片與影片生成（0.4.7）
- [ ] 命令列工具 `seme`
- [ ] 純終端機 TUI
- [ ] 流動版夥伴 App（電腦端已經可以配對和連接手機，預設開啟；手機 App 還沒公開發布）

缺少什麼？歡迎在 [issue](https://github.com/stabledge/stabledge/issues) 告訴我們。

<a id="faq"></a>

## 常見問題

**這是開源軟件嗎？**
這是 [Fair Source](https://fair.io)：原始碼完全公開，你可以自由使用、修改和再分發，只要不用它來建立競爭性的商業產品或服務。每次發布兩年後，該版本會自動變成 Apache-2.0，一個標準的開源授權。

**我可以在公司使用嗎？需要付費嗎？**
可以，而且免費。授權明確允許在公司內部使用。

**需要帳戶嗎？**
不需要。Me 沒有帳戶，安裝、連接模型即可開始使用。

**可以完全離線執行嗎？**
使用本機模型（Ollama、vLLM 等）時，對話不需要網絡。只有檢查更新需要網絡；0.4.6 不傳送使用統計，由下一個版本起，統計也只會在連線時傳送。

**我的 API 金鑰安全嗎？**
金鑰存放在作業系統的憑證庫內，從不寫入設定檔，也不會進入模型上下文。每條金鑰只會送到你儲存時確認過的地址。但這不是硬隔離：在本機以你的身分執行的程式，包括代理執行的指令，理論上都讀得到。透過 SSH 或 WinRM 登入使用時，金鑰會退回存成明文檔案，見 [PRIVACY.md](PRIVACY.md)。

**可以與 StablEdge Team 一同安裝嗎？**
可以。兩者的資料完全分開存放。

## 授權

StablEdge Me 以 [Functional Source License 1.1, ALv2 Future License](LICENSE) 授權。

- 你可以為任何目的使用、複製、修改和再分發，**但不得構成競爭性使用（Competing Use）**：把它或實質相似的東西作為商品或服務提供給他人。
- 個人使用、公司內部使用、非商業的教育與研究，以及為被授權者提供的專業服務，都明確允許。
- **每次發布兩年後，該版本也以 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) 提供**，不受上述限制。

第三方檔案（如 FFmpeg、字體、圖示、修改過的第三方程式碼）各自按其授權條款授權，不適用 FSL，也不會轉為 Apache-2.0，清單見 [NOTICE](NOTICE)。

「StablEdge」「StablEdge Me」「稳定岛」名稱和標誌是商標，不在這些授權範圍內。分發修改過的版本可以繼續使用 StablEdge 的名稱和圖示，條件是：在關於頁面、下載頁面或商店頁面、發布說明裡寫明「基於 StablEdge Me 修改，非官方版本」（Modified from StablEdge Me — not an official build），寫上修改者，連結回本儲存庫，並且不得自稱官方版。完整條件見 [TRADEMARKS.md](TRADEMARKS.md)。

## 參與貢獻

歡迎提出 issue、重現步驟和設計討論。**目前仍不接受 Pull Request**；待我們的貢獻者授權協議（CLA）推出後便會開放。見 [CONTRIBUTING.md](CONTRIBUTING.md)。

回報安全問題請依照 [SECURITY.md](SECURITY.md)。請不要開公開的 issue。

## 聯絡我們

<img src="docs/images/wechat-qr.png" alt="WeChat QR 碼" width="180" align="right" />

- 官方網站：[www.stabledge.com](https://www.stabledge.com/en/)
- WeChat：掃描右邊的 QR 碼
- 電郵：[iout@live.com](mailto:iout@live.com)
- 錯誤與建議：[GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star 歷史

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star 歷程圖表" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 致謝

StablEdge Me 站在 [Tauri](https://tauri.app)、[React](https://react.dev)、[FastAPI](https://fastapi.tiangolo.com)、[LanceDB](https://lancedb.com)、[Tantivy](https://github.com/quickwit-oss/tantivy)、[Model Context Protocol](https://modelcontextprotocol.io)、[FFmpeg](https://ffmpeg.org) 和 [Git for Windows](https://gitforwindows.org) 的肩膀上。

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
