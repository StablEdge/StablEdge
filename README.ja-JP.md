<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me：実際にパソコン上の仕事を片付ける AI Agent" width="880" />
</p>

<p align="center">
  StablEdge Me は、あなたのパソコン上で動く AI アシスタントです。自分のモデルを接続して、コードの変更やテストの実行、ブラウザの操作、Word・Excel・PowerPoint ファイルの整理を任せられます。大きな仕事は子 Agent に分けて並行して進められます。<br/>
  StablEdge アカウントの登録は不要で、モデルへのリクエストはこのパソコンから、選んだプロバイダーまたはローカルモデルへ直接送られます。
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
OpenAI、Anthropic、DeepSeek、Qwen、Kimi などのプロバイダー、OpenAI または Anthropic 互換のあらゆる API、あるいはローカルの Ollama、vLLM、LM Studio に接続できます。モデルコアはアプリと一緒にローカルプロセスとして起動し、リクエストはプロバイダーへ直接送られます。API Key はデフォルトで OS の資格情報ストアに保存され、モデルのコンテキストには入りません。しかも、API Key は保存したときのアドレスにしか送られず、アドレスが変わるときは先にあなたの確認を求めます。

**エンジニアチームを率いるようにコードを書く。**
Agent はリポジトリ全体を読んでから動き出します。コードを変更し、ビルドとテストを実行し、エラーを見ながら通るまで直し続けます。コードエディターとターミナルを内蔵し、Git のコミット、ブランチ、競合解決もできます。会話ごとに独自の worktree を開けるので、あなたが手を付けている変更には触れません。GitHub Actions や GitLab CI が落ちたら、失敗ログを読んで直し、再実行します。SSH でリモートサーバー上の作業も可能です。プロジェクトにルールファイルを置けば、チームの決まりに沿ってコードを書きます。

**コードだけではありません。**
ファイル、ブラウザ、Word、Excel、PowerPoint も直接編集できます。変更は会話ごとに記録され、全体でも一部でも元に戻せます。リスクの高い操作は先に確認を求めます。

**Agent 1 つでチームまるごと。**
大きな仕事は子 Agent に分けて並行できます。調査担当は読み取り専用でレポートを書き、実行担当はそれぞれ独立した git ブランチでコードを変更し、互いに上書きしません。レビュー後にあなたのワークスペースへマージされます。

**自分で自分を拡張する。**
Skill、プラグイン、MCP サーバーに対応。Agent が新しいプラグインや Skill を書いてくれます。コードの変更はあなたが確認してから読み込まれ、いつでも前のバージョンに戻せます。

**覚えていて、見つけてくれる。**
ローカルの知識ベースがあなたの文書をインデックス化し、アップロードはしません。長期記憶が好みやプロジェクトの決まりを覚えています。会話は全文検索でき、スケジュールで自動実行もできます。

**パソコンから離れていても。**
IM チャネル経由で自宅のパソコンを遠隔操作できます。

**使った分がひと目でわかる。**
日別・モデル別・会話別にトークンと費用を集計します。単価は自分で入力でき、Agent に公式価格表から入れさせることもできます。

## デモ

**初回起動：モデルを接続して、すぐチャット開始**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="初回起動でモデルを接続" width="880" /></p>

**子 Agent がそれぞれのブランチで並行してコードを変更し、レビュー後にマージ**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="子 Agent が並行してコードを変更" width="880" /></p>

**ひとことで請求書 PDF を Excel にまとめる**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="請求書を Excel にまとめる" width="880" /></p>

**プラグイン作成モードを開くと、Agent が自分のプラグインを書き、あなたが承認してから読み込む**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="Agent がプラグインを書く" width="880" /></p>

**Agent がブラウザを開いて代わりに調べる**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="Agent がブラウザを操作" width="880" /></p>

## ひと目でわかる

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="並行する子 Agent" /> **子 Agent が並行**：各自のブランチで作業し、レビュー後にマージ | <img src="docs/images/agent-office-en.png" alt="Agent が Excel を編集" /> **Office 文書を編集**：表の中で直接変更、変更はセルごとに見える |
| <img src="docs/images/providers-en.png" alt="モデルとプロバイダー" /> **モデルとプロバイダー**：ウィザードで接続、Key はキーチェーンへ | <img src="docs/images/usage-en.png" alt="使用量と費用" /> **使用量と費用**：日別・モデル別・会話別に集計 |

## 機能一覧

**Agent**

- 複数の会話とプロジェクトワークスペース。会話同士でメッセージを送り合って協力できます
- 子 Agent：調査、簡単な検索、実際のコード変更の役割。バックグラウンドで並行に動き、結果は自動で戻ります
- 定時タスク：決めた時刻に会話を自動で開始
- 長期記憶：個人の好み、プロジェクトの決まり、作業の経験を階層ごとに保存

**コードを書く**

- リポジトリ全体を読み、コードを変更し、ビルドとテストを実行して、エラーを見ながら直し続ける
- コードエディターとターミナルを内蔵（PowerShell、CMD、bash）。時間のかかるタスクはバックグラウンドで動き、終わると通知
- Git：コミット、ブランチ、競合解決。会話ごとに独立した worktree を開ける
- 子 Agent がそれぞれ独立したブランチで変更し、diff をレビューしてからワークスペースへマージ
- CI：GitHub Actions、GitLab CI の状態と失敗ログを確認し、直してから再実行
- SSH リモートプロジェクト：サーバー上でファイルを読み書きし、コマンドを実行
- プロジェクトのルールファイル：決まりに沿ってコードを書く。コマンドで使うシークレットは環境変数から渡し、会話には入れない

**パソコンでの作業**

- ファイル：読み取り、書き込み、検索。変更は元に戻せる
- ブラウザ：Agent 専用のバックグラウンドブラウザがあり、いま見ているページも操作できる
- Office：Word、Excel、PowerPoint を直接読み書き、バージョンスナップショット付き

**モデル**

- ローカル：Ollama、LM Studio、vLLM、llama.cpp、Xinference、LocalAI
- クラウド：OpenAI、Anthropic、DeepSeek、Qwen、Kimi、Zhipu、Doubao、MiniMax、OpenRouter、および OpenAI または Anthropic 互換のあらゆる API（New API のようなゲートウェイを含む）

- 使用量と費用の統計。入力、出力、キャッシュ、思考などの多次元で価格計算に対応

**拡張**

- Skill：Word、Excel、PowerPoint、PDF、Skill 作成、プラグイン作成、テーマ作成などを内蔵。URL、GitHub、アーカイブから追加インストールも可能
- プラグイン：独自の UI やウィンドウを持てる
- MCP：任意の MCP サーバーに接続
- テーマ：自分のテーマパックを作成

**インターフェース**

- 15 言語の UI
- 複数ウィンドウ、ライトテーマとダークテーマ

<a id="get-started-in-three-steps"></a>

## 3 つのステップではじめる

1. **ダウンロードしてインストール**：[Releases](https://github.com/stabledge/stabledge/releases/latest) から、お使いのプラットフォーム用のインストーラーをダウンロードします。
2. **モデルを接続**：初回起動ウィザードでプロバイダーを選び、API Key を貼り付け、テストに通ったら既定のモデルを選びます。ローカルモデルなら、ローカルサービスで認証が有効になっていない場合に限り Key は空でも構いません。Windows 版は現在、ローカルサービスに接続できない場合があります。Linux 版と macOS 版にはこの問題はありません。
3. **仕事をひとつ任せる**、たとえば：
   - 「このプロジェクトがビルドできない原因を調べて、直して、何を変えたかはっきり書いて」
   - 「このフォルダーの請求書 PDF を 1 つの Excel にまとめて。シートは月ごとに分けて」
   - 「この 3 社の競合の価格を調べて、出典付きの 1 ページ比較を書いて」

## 企業チームですか？StablEdge 公式版を試す

StablEdge 公式版は私たちが運営しており、**企業のお客様専用で、個人には公開していません**。企業が開通すると、メンバーはログインしてすぐ使えます。モデルは私たちが接続し、企業がまとめて精算するので、一人ひとりがプロバイダーを探したり API Key を申請したりする必要はありません。チーム機能もあります。AI 社員にタスクを割り当て、ボードで受け入れ確認、同僚と協力、知識ベースを共有、管理画面。プライベートデプロイは計画中です。ご希望の方はお問い合わせください。

<p>
  <a href="https://www.stabledge.com/product/"><b>公式版について</b></a> ·
  <a href="https://www.stabledge.com/download/">ダウンロード</a> ·
  <a href="mailto:support@stabledge.com">お問い合わせで開通</a>
</p>

## 対応プラットフォーム

| プラットフォーム | デスクトップ版 | ターミナル版（TUI） |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11（x64） | `.exe` | 名前に `-tui` が付く `.zip` |
| Linux（x64） | `.deb`、`.rpm` | 名前に `-tui` が付く `.deb`、`.rpm` |
| macOS 12+（Apple シリコン、Intel） | `.pkg` | 未リリース |

- デスクトップ版は自動でアップデートを確認し、各アップデートパッケージは署名で検証されます。ターミナル版はまだ自動でアップデートせず、アップグレード時は新しいバージョンをダウンロードします。
- Linux ではデスクトップ版とターミナル版はどちらか一方しかインストールできません。`sudo apt install ./<file>.deb` か `sudo dnf install ./<file>.rpm` でインストールすると、依存関係も自動で入ります。
- Windows のインストールパッケージは今も 0.4.6 の初回リリース版です。Linux と macOS のパッケージは新しく、いくつかの修正が入っています。詳しくは[リリースノート](https://github.com/stabledge/stabledge/releases/tag/v0.4.6)を参照してください。
- Me のデータディレクトリとキーチェーン項目は StablEdge Team と分けて保持されるので、両方を同じパソコンに入れられます。

<a id="how-it-works"></a>

## 仕組み

```mermaid
flowchart LR
  UI["UI<br/>React"] <--> Host["ホスト<br/>Rust · Tauri"]
  Host <--> Agent["Agent エンジン<br/>Python"]
  Agent --> Core["モデルコア<br/>ローカルプロセス · mh/"]
  Core --> P1["クラウドプロバイダー"]
  Core --> P2["ローカルモデル"]
  Host --- KC[("システムキーチェーン")]
  Host --- FS[("ファイル · ターミナル · ブラウザ")]
```

- **ホスト（Rust）**：ファイル、ターミナル、ネットワークの操作はすべてここを通ります。パスの検証、製品ディレクトリの保護、リスクの高い操作の承認、キーチェーンの読み書きを担当し、Agent はこれを迂回できません。
- **Agent エンジン（Python）**：会話、ツール呼び出し、子 Agent、記憶、知識ベースを担当します。
- **モデルコア（`mh/`）**：各プロバイダーのインターフェースを一つにまとめ、呼び出しごとの使用量と費用を計算します。動くのはあなたのパソコン上だけで、API Key はホストが渡すので Agent には見えません。

## プライバシーとネットワーク接続

Me はアカウント不要です。会話、ファイル、知識ベース、API Key はすべてあなたのパソコンに残ります。

Me が接続するのは次の場所だけです：

| 接続先 | いつ | 送る内容 |
| --- | --- | --- |
| 設定したモデルプロバイダー | モデル呼び出しのたび | そのリクエストの内容をプロバイダーへ直接送信 |
| `github.com`（および GitHub のダウンロードサーバー） | アップデートの確認とダウンロード | あなたに関する情報は送らず、アップデート一覧、更新通知、署名済みインストールパッケージだけをダウンロード |
| `stabledge.cn` | アップデートの確認とダウンロード。中国本土向けの予備アドレスで、GitHub に接続できないときだけ接続 | github.com と同じく、あなたに関する情報は送らず、アップデート一覧、更新通知、署名済みインストールパッケージだけをダウンロード |
| `stats.stabledge.com` | 0.4.6 は接続しない。次のバージョンから 1 日最大 1 回 | 匿名の使用統計（下記参照） |
| `stats.stabledge.com` | 0.4.6 は接続しない。次のバージョンからフィードバックを送るときだけ | あなたが書いたフィードバック、[PRIVACY.md](PRIVACY.md#feedback-window-notice) 参照 |
| `relay.stabledge.com` | 0.4.6 時点では未提供（それまでは同じローカルネットワーク内でしか携帯をペアリングできず、提供開始後のアップグレードも不要）。携帯をペアリングしてから接続します：ペアリング中、またはペアリング済みの携帯がつながっている間（このとき制御用の接続を 1 本保ちます）。携帯機能は既定でオンで、携帯をペアリングしていなければ接続しません。 | 携帯とパソコンの間のメッセージ。暗号化中継を経由し、データは保持しない |
| あなたのローカルネットワーク（受信） | 携帯をペアリングした後、携帯機能がオンの間 | ローカルネットワーク上でペアリング済みの携帯だけが使える TLS ポートを待ち受け、コンピューター名と会話の内容をペアリング済みの携帯に送る |

これらのサービスにつながらないとき（オフライン、隔離されたネットワーク）でも、Me はそのまま使え、エラーも表示しません。携帯接続をすべて切りたいときは、「StablEdge モバイル」パネルで「スマートフォンの接続を許可」をオフにします。すべての携帯が即座に切断され、ローカルネットワークのポートでの待ち受けも止まります。

ウェブ検索、サードパーティの Skill、チャットチャネル、ローカルモデルを使うプラグインなどの機能は、あなたが使うときだけそれぞれのアドレスに接続します。完全な一覧は [PRIVACY.md](PRIVACY.md) にあります。

### 匿名の使用統計

**0.4.6 は使用統計を送信せず、フィードバックウィンドウもありません。どちらも次のバージョンから提供されます。**

次のバージョンから、アプリは 1 日最大 1 回匿名の統計を送信します。**既定でオンで、設定ではオフにできません**。ソースから自分でビルドした版も送信します。内容は次のとおりだけです：ランダムなインストール番号、製品形態、ビルドライン、バージョン番号、OS の種類、プロセッサーアーキテクチャ、インストールパッケージの入手元、初回起動かどうか、アップグレード前のバージョン番号。国や地域はサーバーがネットワークアドレスから割り出し、ネットワークアドレスはすぐに破棄します。

**個人情報は一切含みません**：アカウント、メールアドレス、電話番号、デバイス番号、コンピューター名、ユーザー名、ハードウェア情報、ファイル、パス、会話、あなたが入力した内容は一切収集しません。

フィールドのプロトコル名と例、保存期間、国内外のサーバーでの扱いは、[PRIVACY.md](PRIVACY.md#usage-statistics-fields) を参照してください。

## ロードマップ

- [x] Windows、Linux のデスクトップ版とターミナル版（0.4.6）
- [x] macOS のデスクトップ版（0.4.6）
- [ ] macOS のターミナル版
- [ ] 音声文字起こし、画像・動画生成を自分のプロバイダーで（0.4.7）
- [ ] 独立したコマンドラインの小さなツール（ターミナル版とは別物）
- [ ] 携帯コンパニオンアプリ（デスクトップ版ではすでに携帯のペアリングと接続ができ、既定でオン。携帯アプリはまだ公開されていません）

ほしい機能があれば、[Issue](https://github.com/stabledge/stabledge/issues) で教えてください。

<a id="faq"></a>

## よくある質問

**これはオープンソースですか？**
[Fair Source](https://fair.io) です。ソースはすべて公開されていて、自由に使用、変更、再配布できますが、私たちと競合する商用製品やサービスに使うことだけはできません。各バージョンはリリースから 2 年経つと自動的に Apache-2.0 に切り替わり、標準的なオープンソースライセンスになります。

**会社で使えますか？料金はかかりますか？**
使えますし、無料です。社内での利用はライセンスで明確に認められています。

**アカウント登録は必要ですか？**
不要です。Me にアカウントの仕組みはありません。インストールしてモデルを接続すればすぐ使えます。

**完全にオフラインで使えますか？**
ローカルモデル（Ollama、vLLM など）なら、会話にネットワークは要りません。ネットワークが必要なのはアップデートの確認だけです。0.4.6 は使用統計を送信せず、次のバージョンからは統計もオンラインのときに送信されます。

**API Key は安全ですか？**
Key はデフォルトで OS の資格情報ストアに保存され、設定ファイルには書き込まれず、モデルのコンテキストにも入りません。Key は保存時に確認したアドレスにしか送られません。ただし、これは厳密な分離ではありません。あなたの権限で動くプログラム、つまり Agent が実行するコマンドも、理論上は読み取れます。Linux のターミナル版（ヘッドレスモードを含む）で使えるキーチェーンが見つからない場合や、Windows のログオンセッションに資格情報セットがない場合（SSH や WinRM の一部のセッションなど）は、Key は暗号化されていないローカルファイルに保存されるようになり、ターミナル版がその旨を通知します。[PRIVACY.md](PRIVACY.md) を参照してください。

**Team 版と同じパソコンに入れられますか？**
入れられます。両者のデータは完全に分かれています。

## ライセンス

StablEdge Me は [Functional Source License 1.1（ALv2 Future License）](LICENSE) です。

- どんな目的でも使用、コピー、変更、再配布できます。**唯一の例外は競合利用（Competing Use）**です。それ自体、または機能的に実質同じものを、商用製品やサービスとして他人に提供することはできません。
- 自分の利用、社内での利用、非商業の教育・研究、ライセンシーへの専門サービスは、いずれも明確に認められています。
- **各バージョンはリリースから 2 年経つと、同じバージョンが [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0) でも提供され**、上の制限は適用されなくなります。

リポジトリ内のサードパーティーファイル（FFmpeg、フォント、アイコン、変更を加えたサードパーティーコードなど）は、それぞれのライセンスに従い、FSL は適用されず、Apache-2.0 にも切り替わりません。一覧は [NOTICE](NOTICE) にあります。

「StablEdge」「StablEdge Me」「稳定岛」の名称と Logo は商標で、上記のライセンスの対象外です。変更した版を配布する場合も StablEdge の名称とアイコンを使い続けられます。条件は、About ページ、ダウンロードページまたはストアページ、リリースノートに「StablEdge Me をベースにした非公式版」（Modified from StablEdge Me — not an official build）と書き、変更者を記載し、このリポジトリへリンクし、公式版と名乗らないことです。完全な条件は [TRADEMARKS.md](TRADEMARKS.md) を参照してください。

## コントリビュート

Issue、再現手順、設計の議論は歓迎します。現在**PR は受け付けていません**：Contributor License Agreement（CLA）が有効になってから開放します。詳しくは [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

セキュリティの問題を見つけたら、[SECURITY.md](SECURITY.md) に従って非公開で報告し、公開 Issue は立てないでください。

## お問い合わせ

<img src="docs/images/wechat-qr.png" alt="WeChat の QR コード" width="180" align="right" />

- 公式サイト：[www.stabledge.com](https://www.stabledge.com/en/)
- WeChat：右の QR コードをスキャンして友だち追加
- メール：[iout@live.com](mailto:iout@live.com)
- 質問や提案：[GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Star の推移

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Star 推移グラフ" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## 謝辞

StablEdge Me は次のプロジェクトの肩に乗っています：[Tauri](https://tauri.app)、[React](https://react.dev)、[FastAPI](https://fastapi.tiangolo.com)、[LanceDB](https://lancedb.com)、[Tantivy](https://github.com/quickwit-oss/tantivy)、[Model Context Protocol](https://modelcontextprotocol.io)、[FFmpeg](https://ffmpeg.org)、[Git for Windows](https://gitforwindows.org)。

---

© 2026 杭州外脑知能科技有限公司
