<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: 実際にパソコン上の仕事を片付ける AI エージェント" width="880" />
</p>

<p align="center">
  好きなモデルでコードを書き、バグを直し、テストを走らせ、ファイルやブラウザ、Office 文書も扱えます。大きな仕事はサブエージェントのチームがそれぞれブランチを開いて並行に進めます。<br/>
  アカウント不要。データが当社のサーバーを通ることはありません。
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <b>日本語</b> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="StablEdge Me メインウィンドウ" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>公式サイト</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>ダウンロード</b></a> ·
  <a href="#get-started-in-three-steps">はじめる</a> ·
  <a href="#how-it-works">仕組み</a> ·
  <a href="#faq">FAQ</a> ·
  <a href="CONTRIBUTING.md">コントリビュート</a>
</p>

## StablEdge Me を選ぶ理由

**あなたのモデルを、あなたのマシンで。**
OpenAI、Anthropic、DeepSeek、Qwen、Kimi などのプロバイダーや、OpenAI 互換・Anthropic 互換の API に接続でき、Ollama、vLLM、LM Studio 経由でローカルモデルも使えます。モデルコアはアプリと並んでローカルプロセスとして動き、リクエストをプロバイダーへ直接送ります。API キーは OS の資格情報ストアに保存され、モデルのコンテキストに入ることはありません。キーは保存した宛先にしか送られず、宛先が変わるときは先に確認されます。

**エンジニアチームを率いるようにコードを書く。**
エージェントはリポジトリ全体を読んでから動き出します。コードを変更し、ビルドとテストを実行し、エラーを読みながら通るまで直し続けます。コードエディターとターミナルを内蔵し、Git のコミット、ブランチ、競合解決もできます。会話ごとに独自のワークツリーを開けるので、作業中の変更には触れません。GitHub Actions や GitLab CI が失敗したら、失敗ログを読んで直し、再実行します。SSH でリモートサーバー上の作業も可能です。プロジェクトにルールファイルを置けば、チームの規約に沿ってコードを書きます。

**コードだけでは終わりません。**
ファイル、ブラウザ、Word・Excel・PowerPoint も直接編集できます。変更は会話ごとに記録され、全体でも一部でも元に戻せます。危険な操作の前には承認を求めます。

**エージェント 1 つで、チームまるごと。**
大きな仕事は、並行して動くサブエージェントに分けて任せられます。リサーチ担当は読み取り専用で調べてレポートを書き、ビルダーはそれぞれの独立した git ブランチでコードを変更するので、互いの変更を上書きしません。作業はレビュー後にワークスペースへマージされます。

**自分で自分を拡張します。**
スキル、プラグイン、MCP サーバーに対応しています。エージェントは新しいプラグインやスキルを作れます。コードの変更は承認後に初めて読み込まれ、いつでも前のバージョンに戻せます。

**覚えていて、見つけ出します。**
ローカルの知識ベースは文書をアップロードせずにインデックス化します。長期記憶は好みやプロジェクトの決まりごとを保持します。会話は全文検索でき、スケジュール実行も可能です。

**席を外しているときも。**
IM チャネルから自宅のパソコンを操作できます。

**使ったぶんがわかります。**
日別・モデル別・会話別のトークン数とコストを表示します。価格は自分で入力することも、エージェントにプロバイダーの公式価格表から入力させることもできます。

## デモ

**初回起動：モデルを接続してチャットを開始**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="初回起動時のモデル接続" width="880" /></p>

**サブエージェントが各自のブランチで並行してコードを変更し、レビュー後にマージ**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="並行して作業するサブエージェント" width="880" /></p>

**請求書 PDF のフォルダーを、ひとことで Excel の集計表に**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="請求書を Excel に集計" width="880" /></p>

**プラグイン作成モードでは、エージェントが自分のプラグインを書き、承認後にだけ読み込まれます**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="プラグインを書くエージェント" width="880" /></p>

**エージェントがブラウザを操作して調べものをします**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="ブラウザを操作するエージェント" width="880" /></p>

## ひと目でわかる

|                                                                                                                                          |                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="並列サブエージェント" /> **並列サブエージェント**：ブランチを分けて進め、レビュー後にマージ | <img src="docs/images/agent-office-en.png" alt="エージェントが Excel を編集" /> **Office 編集**：スプレッドシート上でセルごとに直接変更 |
| <img src="docs/images/providers-en.png" alt="モデルとプロバイダー" /> **モデルとプロバイダー**：ガイド付きで設定、キーはキーチェーンへ   | <img src="docs/images/usage-en.png" alt="使用量とコスト" /> **使用量とコスト**：日別・モデル別・会話別                                  |

## 機能

**エージェント**

- 複数の会話とプロジェクトワークスペース。会話同士でメッセージを送り合って協力できます
- リサーチ、簡単な調べもの、実際のコード変更を担うサブエージェント。バックグラウンドで並行して動き、自動で結果を報告します
- 決めた時刻に会話を開始するスケジュールタスク
- 個人的な好み、プロジェクトの決まりごと、学んだことを覚える長期記憶

**コーディング**

- リポジトリ全体を読み、コードを変更し、ビルドとテストを実行して、エラーが消えるまで直し続ける
- コードエディターとターミナルを内蔵（PowerShell、CMD、bash）。時間のかかる処理はバックグラウンドで動き、終わると通知します
- Git：コミット、ブランチ、競合の解決。会話ごとに独立したワークツリーを開ける
- サブエージェントがそれぞれのブランチで変更し、diff をレビューしてからワークスペースにマージ
- CI：GitHub Actions、GitLab CI のステータスと失敗ログを確認し、直してから再実行
- SSH リモートプロジェクト：サーバー上でファイルの読み書きやコマンド実行
- プロジェクトのルールファイル：規約に沿ってコードを書く。コマンドで使うシークレットは環境変数から渡し、会話には入れない

**パソコンでの作業**

- ファイル：読み取り、書き込み、検索、元に戻す操作
- ブラウザ：エージェント専用のバックグラウンドブラウザを持ち、いま見ているページでも作業できます
- Office：Word、Excel、PowerPoint ファイルを直接読み書きでき、バージョンスナップショット付き

**モデル**

- ローカル：Ollama、LM Studio、vLLM、llama.cpp、Xinference、LocalAI
- クラウド：OpenAI、Anthropic、DeepSeek、Qwen、Kimi、Zhipu、Doubao、MiniMax、OpenRouter、および OpenAI 互換・Anthropic 互換の API（New API などのゲートウェイを含む）

- 使用量とコストの追跡。入力、出力、キャッシュ、推論を別々に価格設定

**拡張**

- スキル：Word、Excel、PowerPoint、PDF 向けの組み込みスキル、スキルの作成、プラグインの作成、テーマの作成。URL、GitHub、zip ファイルから追加インストールも可能
- プラグイン：独自の UI やウィンドウを持てます
- MCP：任意の MCP サーバーに接続
- テーマ：自分のテーマパックを作成

**インターフェース**

- 15 言語の UI
- 複数ウィンドウ、ライトテーマとダークテーマ

<a id="get-started-in-three-steps"></a>

## 3 つのステップではじめる

1. **インストール**：[Releases](https://github.com/stabledge/stabledge/releases/latest) からお使いのプラットフォーム用パッケージをダウンロードします。
2. **モデルを接続**：初回起動ウィザードでプロバイダーを選び、API キーを貼り付け、テストを実行して既定のモデルを選びます。ローカルモデルにはキーは不要です。
3. **仕事を頼む**、たとえば：
   - 「このプロジェクトがビルドできない原因を調べて直して、変更点を説明して」
   - 「このフォルダーの請求書 PDF を 1 つの Excel ファイルにまとめて。シートは月ごとに分けて」
   - 「この 3 社の競合の価格を調べて、出典付きの 1 ページの比較表を書いて」

## モデルの設定を自分でしたくない？StablEdge を試す

StablEdge は当社が代わりに運用するエディションで、**法人にも個人にもご利用いただけます**。登録すればすぐに作業を始められます。モデルはすでに接続済みで使ったぶんだけ課金されるので、プロバイダーを選んだり API キーを管理したりする必要はありません。チーム機能も備えています。AI ワーカーにタスクを割り当て、ボードでレビューし、同僚と協力し、知識ベースを共有できます。企業向けのプライベートデプロイにも対応しています。

<p>
  <a href="https://www.stabledge.com/download/"><b>StablEdge をダウンロード</b></a> ·
  <a href="https://www.stabledge.com/product/">できることを見る</a> ·
  <a href="https://www.stabledge.com/pricing/">料金</a>
</p>

## 対応プラットフォーム

| プラットフォーム               | パッケージ                   | 提供開始         |
| ------------------------------ | ---------------------------- | ---------------- |
| Windows 10 / 11 (x64)          | `.exe`                       | 0.4.6            |
| Linux (x64)                    | `.deb`, `.rpm`               | 0.4.6            |
| macOS（Apple シリコン、Intel） | `.dmg`                       | 0.4.6 で後日追加 |
| ターミナルのみ (TUI)           | 名前に `-tui` が付くファイル | 今後のリリース   |

デスクトップアプリは自動でアップデートを確認し、すべてのアップデートは署名で検証されます。Me はデータディレクトリとキーチェーンの項目を StablEdge Team と分けて保持するので、同じパソコンに両方をインストールできます。

<a id="how-it-works"></a>

## 仕組み

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["ホスト<br/>Rust · Tauri"]
  Host <--> Agent["エージェントエンジン<br/>Python"]
  Agent --> Core["モデルコア<br/>ローカルプロセス · mh/"]
  Core --> P1["クラウドプロバイダー"]
  Core --> P2["ローカルモデル"]
  Host --- KC[("システムキーチェーン")]
  Host --- FS[("ファイル · ターミナル · ブラウザ")]
```

- **ホスト（Rust）**：ファイル、ターミナル、ネットワークの操作はすべてここを通ります。パスの検証、アプリ自身のディレクトリの保護、危険な操作の承認ゲート、キーチェーンの扱いを担当します。エージェントはこれを迂回できません。
- **エージェントエンジン（Python）**：会話、ツール呼び出し、サブエージェント、記憶、知識ベース。
- **モデルコア（`mh/`）**：すべてのプロバイダーを 1 つのインターフェースにまとめ、呼び出しごとの使用量とコストも扱います。動くのはあなたのマシン上だけで、API キーはホストが渡すので、エージェントがキーを見ることはありません。

## プライバシーとネットワークアクセス

Me はアカウント不要です。会話、ファイル、知識ベース、API キーはすべてあなたのパソコンの中に残ります。

Me が接続するのは次のとおりです：

| 接続先                                               | タイミング                                                                                                                                                                                                                                                                                                                    | 送信される内容                                                                                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 設定したモデルプロバイダー                           | すべてのモデル呼び出し                                                                                                                                                                                                                                                                                                        | そのリクエストをプロバイダーへ直接送信                                                                                                      |
| `github.com`（および GitHub のダウンロードサーバー） | アップデートの確認とダウンロード                                                                                                                                                                                                                                                                                              | あなたに関する情報は送りません。アップデートのマニフェスト、更新通知、署名済みインストーラーをダウンロードするだけです                      |
| `stabledge.cn`                                       | アップデートの確認とダウンロード、中国本土向けのミラー。GitHub に接続できないときだけ使います                                                                                                                                                                                                                                 | github.com と同じ：あなたに関する情報は送りません。アップデートのマニフェスト、更新通知、署名済みインストーラーをダウンロードするだけです   |
| `stats.stabledge.com`                                | 0.4.6 にはありません。次のバージョンから：1 日最大 1 回                                                                                                                                                                                                                                                                       | 匿名の使用統計（下記参照）                                                                                                                  |
| `stats.stabledge.com`                                | 0.4.6 にはありません。次のバージョンから：フィードバックを送信したときだけ                                                                                                                                                                                                                                                    | 書いたフィードバック（[PRIVACY.md](PRIVACY.md#feedback-window-notice) 参照）                                                                |
| `relay.stabledge.com`                                | 0.4.6 時点では未稼働です（稼働までは携帯のペアリングは同じローカルネットワーク内のみ。稼働後のアップグレードは不要）。携帯をペアリングしたときだけ接続します。ペアリング中、またはペアリング済みの携帯が接続している間（その間、制御用の接続を 1 本保持します）。携帯機能は既定でオンですが、ペアリングするまで接続しません。 | 携帯とパソコンの間のメッセージ。データを保持しない暗号化リレー経由                                                                          |
| ローカルネットワーク（受信）                         | 携帯をペアリングした後、携帯機能がオンの間                                                                                                                                                                                                                                                                                    | ペアリング済みの携帯だけが使える TLS ポートをローカルネットワーク上で待ち受け、コンピューター名と会話の内容をペアリング済みの携帯に送ります |

これらのサービスのいずれかに接続できないとき（オフライン、隔離されたネットワークなど）でも、Me は動き続け、エラーも表示しません。すべての携帯接続を止めるには、「StablEdge モバイル」パネルで「スマートフォンの接続を許可」をオフにしてください。すべての携帯の接続がすぐに切断され、ローカルネットワークのポートでの待ち受けも停止します。

Web 検索、サードパーティのスキル、チャットチャネル、ローカルモデルを使うプラグインなどの機能は、使うときだけそれぞれの接続先に接続します。完全な一覧は [PRIVACY.md](PRIVACY.md) を参照してください。

### 匿名の使用統計

**StablEdge Me 0.4.6 は使用統計を送信せず、フィードバックウィンドウもありません。どちらも次のバージョンで追加されます。**

次のバージョンから、アプリは 1 日最大 1 回匿名の ping を送信します。**既定でオンで、設定からオフにできません**。自分でビルドしたものも送信します。含まれるのは、ランダムなインストール ID、製品、ビルド系統、バージョン、OS の種類、プロセッサーアーキテクチャ、パッケージの入手元、初回起動かどうか、アップグレード直後の前のバージョンだけです。サーバーはネットワークアドレスから国・地域を割り出し、その後アドレスを破棄します。

**個人データは含まれません**：アカウント、メールアドレス、電話番号、デバイス ID、コンピューター名やユーザー名、ハードウェア識別子、ファイル、パス、会話、入力した内容は一切送りません。

プロトコルのフィールド名と例、保存期間、中国国内と国外のサーバーでのデータの扱いについては [PRIVACY.md](PRIVACY.md#usage-statistics-fields) を参照してください。

## ロードマップ

- [x] Windows と Linux のデスクトップアプリ（0.4.6）
- [ ] macOS デスクトップアプリ（0.4.6 に追加）
- [ ] お好みのプロバイダーを使った音声文字起こし、画像・動画生成（0.4.7）
- [ ] コマンドラインツール `seme`
- [ ] ターミナルのみの TUI
- [ ] モバイルコンパニオンアプリ（デスクトップアプリではすでに携帯のペアリングと接続ができ、既定でオンになっています。携帯アプリはまだ一般公開されていません）

足りないものがありますか？[issue](https://github.com/stabledge/stabledge/issues) で教えてください。

<a id="faq"></a>

## よくある質問

**これはオープンソースですか？**
[Fair Source](https://fair.io) です。ソースはすべて公開されており、競合する商用製品やサービスの構築に使わない限り、自由に使用、変更、再配布できます。各リリースは 2 年後に自動的に標準的なオープンソースライセンスの Apache-2.0 になります。

**仕事で使えますか？費用はかかりますか？**
使え、無料です。社内での利用はライセンスで明確に認められています。

**アカウントは必要ですか？**
いいえ。Me にアカウントはありません。インストールして、モデルを接続すれば、すぐに使えます。

**完全オフラインで動きますか？**
ローカルモデル（Ollama、vLLM など）なら、会話にインターネットは要りません。インターネットが必要なのはアップデートの確認だけです。0.4.6 は使用統計を送信せず、次のバージョンからはオンラインのときにも送信されます。

**API キーは安全ですか？**
キーは OS の資格情報ストアに保存され、設定ファイルには保存されず、モデルのコンテキストに入ることもありません。キーは保存時に確認した宛先にしか送られません。ただし、これは厳密な分離ではありません。あなたとして動くプログラム（エージェントが実行するコマンドを含む）は、理論上は資格情報ストアを読み取れます。SSH や WinRM 経由で使う場合、キーは平文ファイルに保存される方式に戻ります。詳しくは [PRIVACY.md](PRIVACY.md) を参照してください。

**StablEdge Team と一緒にインストールできますか？**
はい。データは完全に分けて管理されます。

## ライセンス

StablEdge Me は [Functional Source License 1.1, ALv2 Future License](LICENSE) の下でライセンスされています。

- あらゆる目的で使用、コピー、変更、再配布できますが、**競合利用（Competing Use）**は除きます。競合利用とは、それ自体または実質的に同様のものを、商用製品やサービスとして他者に提供することです。
- 個人での利用、社内での利用、非商業的な教育・研究、ライセンシー向けの専門サービスは明確に認められています。
- **各リリースは 2 年後に [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) でも利用可能になり**、上記の制限は適用されません。

このリポジトリ内のサードパーティーのファイル（FFmpeg、フォント、アイコン、変更されたサードパーティーのコードなど）はそれぞれ独自のライセンスに従います。FSL は適用されず、Apache-2.0 に切り替わることもありません。一覧は [NOTICE](NOTICE) にあります。

「StablEdge」「StablEdge Me」「稳定岛」およびロゴは商標であり、これらのライセンスの対象外です。変更したビルドは、About ページ、ダウンロードページまたはストアページ、リリースノートに「StablEdge Me をベースにした非公式ビルド」（Modified from StablEdge Me — not an official build）と明記し、変更者を記載し、このリポジトリへのリンクを貼り、公式だと名乗らない場合に限り、StablEdge の名前とアイコンを使えます。完全な条件は [TRADEMARKS.md](TRADEMARKS.md) を参照してください。

## コントリビュート

Issue、再現手順、設計の議論は歓迎します。**プルリクエストはまだ受け付けていません**。Contributor License Agreement（CLA）の運用開始後に受け付けます。[CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

セキュリティ上の問題を報告する方法は [SECURITY.md](SECURITY.md) に従ってください。公開の Issue は立てないでください。

## お問い合わせ

<img src="docs/images/wechat-qr.png" alt="WeChat の QR コード" width="180" align="right" />

- 公式サイト：[www.stabledge.com](https://www.stabledge.com/en/)
- WeChat：右の QR コードをスキャン
- メール：[iout@live.com](mailto:iout@live.com)
- 不具合やアイデア：[GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star 履歴

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star 履歴グラフ" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 謝辞

StablEdge Me は [Tauri](https://tauri.app)、[React](https://react.dev)、[FastAPI](https://fastapi.tiangolo.com)、[LanceDB](https://lancedb.com)、[Tantivy](https://github.com/quickwit-oss/tantivy)、[Model Context Protocol](https://modelcontextprotocol.io)、[FFmpeg](https://ffmpeg.org)、[Git for Windows](https://gitforwindows.org) の上に成り立っています。

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
