<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me：真正在你電腦上把工作做完的 AI Agent" width="880" />
</p>

<p align="center">
  StablEdge Me 是運行在你電腦上的 AI 助手。接入自己的模型，讓它改程式碼、跑測試、操作瀏覽器，或整理 Word、Excel 和 PowerPoint 檔案；大型工作可以分給子 Agent 並行處理。<br/>
  毋須註冊 StablEdge 帳戶，模型請求會從本機直接發給你選擇的服務商或本地模型。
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
  <a href="https://www.stabledge.com/en/"><b>官網</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>下載</b></a> ·
  <a href="#get-started-in-three-steps">上手三步</a> ·
  <a href="#how-it-works">工作原理</a> ·
  <a href="#faq">常見問題</a> ·
  <a href="CONTRIBUTING.md">參與貢獻</a>
</p>

## 為什麼用 StablEdge Me

**你的模型，你的電腦。**
接 OpenAI、Anthropic、DeepSeek、Qwen、Kimi 等服務商、任何相容 OpenAI 或 Anthropic 的介面，或本機的 Ollama、vLLM、LM Studio。模型核心作為本機程序隨應用程式啟動，請求直接送給服務商。API Key 預設存在系統憑證庫內，不會進入模型上下文；而且一條 API Key 只會發往你儲存它時的地址，地址變了要先問過你。

**寫程式，像帶一個工程小組。**
Agent 先讀懂整個儲存庫再動手：改程式碼、跑建置和測試、看報錯接著修，直到通過。內建程式編輯器和終端機；Git 提交、分支、解衝突都能做；每個對話可以開自己的 worktree，不會動到你手上的改動。GitHub Actions、GitLab CI 掛了，它能讀失敗日誌、修好、重跑。也可以透過 SSH 到遠端伺服器上做事。在項目裡放一份規則檔案，它就會照你團隊的慣例寫程式。

**不只寫程式。**
檔案、瀏覽器、Word、Excel、PowerPoint 也可以直接改。每一處改動都按對話記錄下來，可以整項或部分還原。高風險操作會先問你。

**一個 Agent 帶一個團隊。**
大型工作可以分給並行運作的子 Agent：調研型的唯讀、寫報告；動手型的在各自獨立的 git 分支上改程式碼，彼此不會覆蓋，審過以後再合併回你的工作區。

**自己擴充自己。**
支援 Skill、外掛程式和 MCP 伺服器。Agent 可以幫你寫一個新的外掛程式或 Skill。程式碼改動要你確認後才會載入，隨時可以退回上一版。

**記得住，找得到。**
本機知識庫為你的文件建立索引，不會上載。長期記憶記住你的偏好和項目慣例。對話可以全文搜尋，也可以排定時間自動執行。

**離開電腦也可以用。**
透過 IM 頻道遙距操控家中的電腦。

**花費多少一目了然。**
按天、模型、對話統計 token 和費用。單價可以自己填，也可以讓 Agent 按官方價目表填。

## 示範

**首次啟動：接一個模型，馬上開聊**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="首次啟動接入模型" width="880" /></p>

**子 Agent 各開分支並行改程式碼，審過再合併**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="子 Agent 並行改程式碼" width="880" /></p>

**一句話把發票 PDF 彙總成 Excel**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="發票彙總成 Excel" width="880" /></p>

**開啟外掛創作模式，Agent 為自己寫外掛，你點頭才載入**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Agent 寫外掛" width="880" /></p>

**Agent 開瀏覽器幫你查資料**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Agent 操作瀏覽器" width="880" /></p>

## 看一看

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="子 Agent 並行" /> **子 Agent 並行**：各自分支，審過再合併 | <img src="docs/images/agent-office-en.png" alt="Agent 編輯 Excel" /> **改 Office 文件**：直接在表格裡改，改動逐格可見 |
| <img src="docs/images/providers-en.png" alt="模型與服務商" /> **模型與服務商**：向導接入，Key 進鑰匙圈 | <img src="docs/images/usage-en.png" alt="用量和費用" /> **用量和費用**：按天、模型、對話統計 |

## 功能一覽

**Agent**

- 多對話、多項目工作區，對話之間可以互相發送訊息協作
- 子 Agent：調研、快速查詢、動手改程式碼幾種角色，背景並行，結果自動送回
- 排程任務：到點自動發起一輪對話
- 長期記憶：個人偏好、項目慣例、做事經驗分層保存

**寫程式**

- 讀整個儲存庫、改程式碼、跑建置和測試，看報錯接著修
- 內建程式編輯器和終端機（PowerShell、CMD、bash），長任務放背景，跑完通知
- Git：提交、分支、解衝突；每個對話可以開獨立 worktree
- 子 Agent 各在獨立分支上改，審過 diff 再合併回工作區
- CI：查看 GitHub Actions、GitLab CI 的狀態和失敗日誌，修好後重跑
- SSH 遠端項目：在伺服器上讀寫檔案、執行指令
- 項目規則檔案：按你的約定寫程式；指令要用的密鑰走環境變數，不進對話

**在電腦上做事**

- 檔案：讀、寫、搜尋，改動可復原
- 瀏覽器：Agent 有自己的背景瀏覽器，也能操作你正在看的頁面
- Office：直接讀寫 Word、Excel、PowerPoint，附版本快照

**模型**

- 本機：Ollama、LM Studio、vLLM、llama.cpp、Xinference、LocalAI
- 雲端：OpenAI、Anthropic、DeepSeek、Qwen、Kimi、Zhipu、Doubao、MiniMax、OpenRouter，以及任何相容 OpenAI 或 Anthropic 的介面（包括 New API 這類閘道）

- 用量和費用統計，支援輸入、輸出、快取、思考等多維計價

**擴充**

- Skill：內建 Word、Excel、PowerPoint、PDF、Skill 編寫、外掛程式編寫、主題製作等；也可以從網址、GitHub 或壓縮檔安裝
- 外掛程式：可以有自己的介面和視窗
- MCP：接入任何 MCP 伺服器
- 主題：可以自己做主題包

**介面**

- 15 種介面語言
- 多視窗、淺色與深色主題

<a id="get-started-in-three-steps"></a>

## 上手三步

1. **下載安裝**：到 [Releases](https://github.com/stabledge/stabledge/releases/latest) 下載對應平台的安裝檔案。
2. **接一個模型**：首次啟動的精靈裡選一家服務商，貼上 API Key，測試通過後選一個預設模型。用本機模型的話，本機服務沒有開啟驗證時 Key 可以留空。Windows 版目前可能連不上本機服務，Linux 和 macOS 版沒有這個問題。
3. **交給它一件事**，比如：
   - 「看一下這個項目為什麼編譯不過，修好並寫清楚改了什麼」
   - 「把這個資料夾裡的發票 PDF 彙總成一張 Excel，按月份分 sheet」
   - 「調研三家競品的定價，寫成一頁對比，附上出處」

## 企業團隊？試試 StablEdge 官方版

StablEdge 官方版由我們營運，**只面向企業客戶，不對個人開放**。企業開通後，成員登入就能用：模型由我們接好、企業統一結算，不用每個人自己找服務商、申請 API Key。還有團隊功能：派任務給 AI 員工、看板驗收、和同事協作、共享知識庫、管理後台。私有化部署規劃中，歡迎聯絡我們。

<p>
  <a href="https://www.stabledge.com/product/"><b>了解官方版</b></a> ·
  <a href="https://www.stabledge.com/download/">下載</a> ·
  <a href="mailto:support@stabledge.com">聯絡我們開通</a>
</p>

## 支援的平台

| 平台 | 圖形版 | 終端機版（TUI） |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11（x64） | `.exe` | 檔名帶 `-tui` 的 `.zip` |
| Linux（x64） | `.deb`、`.rpm` | 檔名帶 `-tui` 的 `.deb`、`.rpm` |
| macOS 12+（Apple 晶片、Intel） | `.pkg` | 暫未發布 |

- 圖形版會自動檢查更新，每個更新包都有簽章驗證。終端機版暫不支援自動更新，升級時下載新版本。
- Linux 上圖形版和終端機版只可安裝一個。用 `sudo apt install ./<檔案>.deb` 或 `sudo dnf install ./<檔案>.rpm` 安裝，依賴套件會自動裝上。
- Windows 安裝檔案目前仍是 0.4.6 首發版；Linux 和 macOS 套件較新，多了幾項修正，見[發布說明](https://github.com/stabledge/stabledge/releases/tag/v0.4.6)。
- Me 的資料目錄和鑰匙圈項目與 StablEdge 團隊版分開，兩者可以安裝在同一部電腦上。

<a id="how-it-works"></a>

## 工作原理

```mermaid
flowchart LR
  UI["介面<br/>React"] <--> Host["主機<br/>Rust · Tauri"]
  Host <--> Agent["Agent 引擎<br/>Python"]
  Agent --> Core["模型核心<br/>本機程序 · mh/"]
  Core --> P1["雲端服務商"]
  Core --> P2["本機模型"]
  Host --- KC[("系統鑰匙圈")]
  Host --- FS[("檔案 · 終端機 · 瀏覽器")]
```

- **主機（Rust）**：所有檔案、終端機和網絡操作都經過它。它負責路徑校驗、產品目錄保護、高風險操作審批和鑰匙圈讀寫，Agent 不能繞開。
- **Agent 引擎（Python）**：負責對話、工具呼叫、子 Agent、記憶和知識庫。
- **模型核心（`mh/`）**：把各家服務商的介面統一起來，計算每次呼叫的用量和費用。它只在本機執行，API Key 由主機交給它，Agent 看不到。

## 私隱和聯網

Me 不需要帳戶。對話、檔案、知識庫和 API Key 都留在你的電腦上。

Me 只會連接下面這些地方：

| 連到哪 | 什麼時候 | 發送什麼 |
| --- | --- | --- |
| 你設定的模型服務商 | 每次呼叫模型 | 當次請求的內容，直接發給服務商 |
| `github.com`（以及 GitHub 的下載伺服器） | 檢查更新、下載更新 | 不發送任何關於你的資料，只下載更新清單、更新通知和簽過名的安裝包 |
| `stabledge.cn` | 檢查更新、下載更新；國內備用地址，GitHub 連不上時才連 | 和 github.com 一樣，不發送任何關於你的資料，只下載更新清單、更新通知和簽過名的安裝包 |
| `stats.stabledge.com` | 0.4.6 不連；下一版起每天最多一次 | 匿名使用統計，見下文 |
| `stats.stabledge.com` | 0.4.6 不連；下一版起只在你提交意見回饋時 | 你填寫的意見回饋，見 [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | 0.4.6 時尚未上線（在此之前手機只能在同一區域網絡內配對，上線後無需升級）。配對手機後才會連：正在配對時，或者已配對的手機連著時（這時會保持一條控制連線）。手機功能預設開著，沒有配對過手機就不會連。 | 手機和電腦之間的訊息，經加密中繼，不保留資料 |
| 你所在的區域網絡（入站） | 配對手機後，只要手機功能開著 | 在區域網絡上監聽一個只有已配對手機能用的 TLS 連接埠；會把電腦名稱和對話內容發給已配對的手機 |

這些服務連不上時（斷網、內網隔離），Me 照常使用，也不報錯。想切斷所有手機連接，在「StablEdge 手機」面板裡關掉「允許手機連接」，會立即中斷所有手機，並停止監聽區域網絡連接埠。

聯網搜尋、第三方 Skill、聊天頻道、帶本機模型的外掛程式等功能，只在你用到時才會連對應的地址，完整清單見 [PRIVACY.md](PRIVACY.md)。

### 匿名使用統計

**0.4.6 不發送使用統計，也沒有意見回饋視窗，下一版起提供。**

下一版起，應用程式每天最多發送一次匿名統計，**預設開啟，設定裡不能關閉**，從原始碼自行編譯的版本也會發送。內容只有：隨機安裝編號、產品形態、建置線、版本號、作業系統類型、處理器架構、安裝包來源、是否首次啟動、升級前的版本號；國家或地區由伺服器從網絡地址換算，網絡地址隨即丟棄。

**不含任何個人資料**：不收帳戶、電郵、手機號碼、裝置編號、電腦名稱、使用者名稱、硬件資料、檔案、路徑、對話或任何你輸入的內容。

欄位的協定名稱和例子、保存期限、境內外伺服器怎麼處理，見 [PRIVACY.md](PRIVACY.md#usage-statistics-fields)。

## 路線圖

- [x] Windows、Linux 圖形版和終端機版（0.4.6）
- [x] macOS 圖形版（0.4.6）
- [ ] macOS 終端機版
- [ ] 語音轉寫、圖片和影片生成，接你自己的服務商（0.4.7）
- [ ] 獨立的命令列小程式（和終端機版不是同一樣東西）
- [ ] 手機隨行 App（電腦端已經可以配對和連接手機，預設開著；手機 App 還沒公開發布）

想要什麼功能，歡迎開 [Issue](https://github.com/stabledge/stabledge/issues) 告訴我們。

<a id="faq"></a>

## 常見問題

**這是開源軟件嗎？**
它屬於 [Fair Source](https://fair.io)：原始碼完全公開，你可以自由使用、修改、再分發，只是不能拿它去做和我們競爭的商業產品或服務。每個版本發布滿 2 年後，該版本自動轉為 Apache-2.0，屆時就是標準的開源授權。

**公司裡可以用嗎？要付費嗎？**
可以，免費。在公司內部使用是授權明確允許的。

**必須註冊帳戶嗎？**
不用。Me 沒有帳戶體系，裝好、接上模型就能用。

**可以完全離線使用嗎？**
接本機模型（Ollama、vLLM 等）時，對話不需要聯網。只有檢查更新要聯網；0.4.6 不發送使用統計，下一版起統計也會在聯網時發送。

**API Key 安全嗎？**
Key 預設存在作業系統的憑證庫內，不寫進設定檔，也不會進入模型上下文。一條 Key 只會發往你儲存它時確認過的地址。但這不是硬隔離：在本機以你的身分執行的程式，包括 Agent 執行的指令，理論上都能讀到。Linux 終端機版（包括無視窗模式）找不到可用的鑰匙圈時，或 Windows 登入工作階段沒有憑證集時（例如部分 SSH、WinRM 工作階段），Key 會改存成未加密的本機檔案，終端機版會提示你，見 [PRIVACY.md](PRIVACY.md)。

**和 Team 版可以安裝在同一部電腦上嗎？**
可以，兩者的資料完全分開。

## 授權

StablEdge Me 採用 [Functional Source License 1.1（ALv2 Future License）](LICENSE)。

- 你可以為任何目的使用、複製、修改、再分發，**唯一的例外是競爭性使用（Competing Use）**：把它，或功能實質相同的東西，作為商業產品或服務提供給別人。
- 自己用、在公司內部用、非商業的教學和研究、為被授權人提供專業服務，都明確允許。
- **每個版本發布滿 2 年後，該版本同時按 [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) 提供**，不再有上面那條限制。

儲存庫裡的第三方檔案（如 FFmpeg、字體、圖示、改過的第三方程式碼）按各自的授權條款授權，不適用 FSL，也不會轉為 Apache-2.0，清單見 [NOTICE](NOTICE)。

「StablEdge」「StablEdge Me」「稳定岛」名稱和 Logo 是商標，不在上述授權範圍內。分發修改過的版本可以繼續用 StablEdge 的名稱和圖示，條件是：在關於頁、下載頁或商店頁、發布說明裡寫明「基於 StablEdge Me 修改，非官方版本」（Modified from StablEdge Me — not an official build），寫上修改者，連結回本儲存庫，並且不得自稱官方版。完整條件見 [TRADEMARKS.md](TRADEMARKS.md)。

## 參與貢獻

歡迎提 Issue、重現步驟和設計討論。目前**暫不接受 PR**：貢獻者授權協議（CLA）生效後才會開放。詳見 [CONTRIBUTING.md](CONTRIBUTING.md)。

發現安全問題，請按 [SECURITY.md](SECURITY.md) 私下報告，不要開公開 Issue。

## 聯絡我們

<img src="docs/images/wechat-qr.png" alt="WeChat QR 碼" width="180" align="right" />

- 官網：[www.stabledge.com](https://www.stabledge.com/en/)
- WeChat：掃右側 QR 碼加好友
- 電郵：[iout@live.com](mailto:iout@live.com)
- 問題和建議：[GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star 趨勢

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star 趨勢圖" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 致謝

StablEdge Me 站在這些項目的肩膀上：[Tauri](https://tauri.app)、[React](https://react.dev)、[FastAPI](https://fastapi.tiangolo.com)、[LanceDB](https://lancedb.com)、[Tantivy](https://github.com/quickwit-oss/tantivy)、[Model Context Protocol](https://modelcontextprotocol.io)、[FFmpeg](https://ffmpeg.org)、[Git for Windows](https://gitforwindows.org)。

---

© 2026 杭州外脑知能科技有限公司
