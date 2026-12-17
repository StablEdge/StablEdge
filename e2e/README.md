# E2E (P10-5a 启动 + 登录 / P10-5b sidecar 消息链路冒烟)

本目录承载 Tauri + WebdriverIO 的最小冒烟链路：

- **P10-5a**：启动应用 → 登录页可见 → 默认账号登录 → 抵达 `AppLayout` 主壳层（侧栏"新建对话"锚点出现）。
- **P10-5b**：登录后输入消息 → sidecar fake 通道吐 token 上屏 → 点停止按钮 → `done.reason="aborted"` → `isStreaming=false`。

范围与边界详见 `docs/执行记录.md` 的 P10-5 smoke 真机证据段，以及 `docs/改造切片清单.md` 的 P10 已完成切片简表。

## 目录结构

```
e2e/
  preflight.mjs                # 系统依赖检查（tauri-driver / msedgedriver / WebKit）
  wdio.conf.mjs                # webdriverio 配置（onPrepare 编译二进制 + spawn tauri-driver）
  helpers/
    env.mjs                    # 子进程 PATH 注入 + STABLEDGE_E2E_FAKE_LLM=1（P10-5b sidecar 测试通道开关）
    data-dir.mjs               # e2e 独立临时数据目录 + e2e keyring 凭据清理
    process.mjs                # tauri-driver 子进程托管 + 关停钩子
    selectors.mjs              # 选择器、P10_E2E_USERNAME/PASSWORD 注入、FAKE_TOKEN_* 常量
    login.mjs                  # 共享：等待主壳层（fail-fast + 双向锁），P10-5a/5b 复用
    office.mjs                 # Office 夹具（office_create_pptx）、右键打开、Ctrl+S、解包 slide1.xml 校验
    docx-fixture.mjs           # docx 夹具生成（纯 Node）：修订小夹具、100 页 500 条批注的大夹具
    office-docx.mjs            # docx 用例共用：写夹具、切修订视图、修订模式改字、接受 / 拒绝、解包校验
  specs/
    smoke.spec.mjs             # P10-5a：启动 + 登录 smoke
    sidecar-stream.spec.mjs    # P10-5b：发消息 → token → 停止 → aborted 双向锁
    office-pptx-save.spec.mjs  # 0.4.5 四十五：打开 pptx → 改标题 → Ctrl+S → 关闭重开校验
    office-docx-review.spec.mjs # docx 修订：三种视图 → 接受 / 拒绝 → 修订模式改字保存 → 撤销越过保存点 → 重做
    office-docx-large.spec.mjs # docx 大文档：100 页、500 条批注，打开、改字保存后批注不丢
    window-minimize-restore.spec.mjs # 主窗口最小化 → 恢复 5 次后仍存活（最小化闪退回归）
```

## 系统前置依赖

通用：

- Node.js ≥ 20
- Rust 工具链（`cargo`）
- `tauri-driver`：`cargo install tauri-driver --locked`

平台：

- **Windows**：`msedgedriver`，必须与本机 **WebView2 Runtime** 版本严格一致（Tauri 应用跑在
  WebView2 上，版本号不一致会在建会话时报 `session not created`）。通常 WebView2 与
  Edge 同版本，不一致时以 WebView2 为准（「设置 → 应用 → 已安装的应用」里的
  Microsoft Edge WebView2 Runtime）。驱动可以放在任意目录，再用
  `STABLEDGE_E2E_DRIVER_DIR` 指定该目录（`helpers/env.mjs` 会把它放在 PATH 最前面）。推荐从
  `https://msedgedriver.microsoft.com/<EDGE_VERSION>/edgedriver_win64.zip`
  下载并解压 `msedgedriver.exe` 到 `~/.cargo/bin` 或其它 PATH 目录。不要使用
  `cargo install --git https://github.com/chippers/msedgedriver-tool`，它取 latest
  版本，不能保证与本机 Edge 严格一致。
- **Linux**：`WebKitWebDriver`
  - Debian/Ubuntu：`sudo apt-get install -y webkit2gtk-driver`
  - Fedora 40+：`sudo dnf install -y webkit2gtk-driver`
  - Arch：`sudo pacman -S webkit2gtk-4.1`
- **macOS**：不支持。`wdio.conf.mjs` 与 `preflight.mjs` 都会主动 fail-fast。

任一缺失时执行 `npm run test:e2e:preflight`，会在终端打印具体的 FAIL 行与修复指引。

## 测试服务器放通（e2e 专用 Tauri 配置）

账号登录走 dev 服务器表里的测试服务器（内网 http 地址）。主干 `tauri.conf.json` 的 CSP
和 `capabilities/default.json` 只放通正式域名与回环地址；而 `check:release`（e2e 构建会经
beforeBuildCommand 执行）发现 `src-tauri/capabilities/dev.json` 就会拦截，所以 e2e 不能靠
dev.json 放通。改用 e2e 专用配置：

1. 复制模板：
   ```powershell
   Copy-Item scripts/tauri.e2e.conf.json.example src-tauri/tauri.e2e.conf.json
   ```
2. 把文件里**所有** `<TEST_SERVER_HOST>` 替换成测试服务器主机（只填主机，不带协议和端口；
   端口由 `:*` 覆盖）。地址从本机 `scripts/servers.json`（或 `scripts/servers.dev.json.example`）
   里 dev 条目的 urls / agentUrl 取，或向团队内部渠道索取。**本文档和任何提交里都不写真实地址**。
3. 不要改其余内容：
   - `app.security.csp` = 主配置 CSP，只在 `connect-src` 末尾追加测试服务器 origin；主配置 CSP
     变动后要同步模板（`check-release-e2e-config.test.mjs` 会对比）。
   - `app.security.capabilities` 的第一项 `"default"` 必须保留。Tauri v2 在该数组非空时只启用
     数组里列出的 capability，`--config` 合并又会整体替换数组，删掉它会让 default 权限全部失效。
   - 内联 capability `e2e-test-server` 的 `http:default` 只放通这一个精确 origin，禁止改成
     `http://*`、`*:*` 等通配主机。
4. `src-tauri/tauri.e2e.conf.json` 已在 `.gitignore` 中，不要提交。

`wdio.conf.mjs` 的 onPrepare 在该文件存在时自动追加
`--config src-tauri/tauri.e2e.conf.json`，并设置 `STABLEDGE_E2E_TAURI_CONFIG`；不存在时打印一行
提示并按原行为构建（测试服务器在内网时登录会报「无法连接到任何服务器」）。跑 e2e 前仍须
移走 `src-tauri/capabilities/dev.json`。

**发版守门**：`check:release` 新增 `scripts/check-release-e2e-config.mjs`——构建带了 e2e 配置且
渠道不是 dev（`STABLEDGE_BUILD_CHANNEL=release / internal` 或非法值）、或不是 `--debug` 构建时拦截；
`tauri.conf.json` / `tauri.*.conf.json` 引用 e2e 配置时一律拦截。e2e 的 dev 渠道 debug 构建正常通过。
跑 e2e 时不要设置 `STABLEDGE_BUILD_CHANNEL`（或设为 `dev`）。

## 独立数据目录（不碰正式版数据）

e2e 不再读写 `%APPDATA%\StablEdge`。每次运行：

1. `wdio.conf.mjs` 的 onPrepare 在构建完成后用 `os.tmpdir()` 建唯一目录 `stabledge-e2e-XXXXXX`，
   写入 `STABLEDGE_E2E_DATA_DIR`。wdio worker → `tauri-driver` → 被测应用逐级继承环境
   （与 `STABLEDGE_E2E_FAKE_LLM` 同一通道）。
2. 宿主（`src-tauri/src/storage/data_root.rs`）读到变量后：数据根 = `<目录>/StablEdge`（`tenants/`、
   `logs/host.log`、crash、sidecar 日志都在下面），默认知识库 / 项目主目录 = `<目录>/home/StablEdge/...`，
   keyring 服务名 = `stabedge-e2e`（Windows 凭据目标 `<user>.stabedge-e2e`，与正式版 `<user>.stabedge` 分开）。
3. 新目录首次登录会弹「初始化 StablEdge」向导：`helpers/login.mjs` 自动走完一次，把知识库根目录显式
   填为 `<目录>/home`。向导卡住或再次出现仍按阻断分支报错。
4. onComplete 时（无论成败；Ctrl+C 等中断走退出钩子）删除 `stabedge-e2e` 服务名下的系统凭据
   （`cmdkey`，只匹配 `.stabedge-e2e` 后缀），再删除临时目录。

**保留现场**：设置 `STABLEDGE_E2E_KEEP_DATA=1` 时，目录和 e2e 凭据都不删，日志里会打印目录位置；
排查完自己删目录，凭据可以用 `cmdkey /list` 找 `.stabedge-e2e` 结尾的条目再 `cmdkey /delete:<target>`。

**守门**：变量只在 debug 构建、且编译期渠道不是 release 时生效（非 dev 渠道还要带
`STABLEDGE_E2E_FAKE_LLM=1`）。release 构建或 release 渠道会忽略这个变量，继续用正式数据根，并在
host.log 记一条 `E2E_DATA_DIR_REJECTED`。允许覆盖但值不可用时（空、相对路径、上级目录不存在、
指向文件）拒绝启动：stderr 输出 `E2E_DATA_DIR_INVALID`，退出码 78。`check:release` 发现构建环境带了
这个变量、但渠道不是 dev 或不是 `--debug` 构建时也会拦截。

**单测**：凭据目标解析、`STABLEDGE_E2E_KEEP_DATA` 开关、临时目录删除逻辑在
`e2e/helpers/data-dir.test.mjs`，不需要启动应用：`node --test e2e/helpers/data-dir.test.mjs`；
它和 `check-release-e2e-config.test.mjs` 一样挂在 `npm run test:release-servers` 下（`check:all` 会跑）。

## 凭据

冒烟 spec 必须能登录到一个真实可用的后端账号；凭据通过环境变量注入，不入仓库。
推荐把 `P10_E2E_USERNAME` / `P10_E2E_PASSWORD` 存为密钥环境变量（桌面端密钥管理、CI secret
或系统凭据管理器），由执行环境注入到子进程，避免明文出现在命令行历史和日志里。手工设置（仅限本机临时调试）：

```bash
# Windows PowerShell
$env:P10_E2E_USERNAME = "your-test-user"
$env:P10_E2E_PASSWORD = "your-test-password"

# Linux/macOS bash/zsh
export P10_E2E_USERNAME=your-test-user
export P10_E2E_PASSWORD=your-test-password
```

未设置任一变量时 spec 会主动失败，不会装作通过。

## 命令

```bash
# 仅跑前置依赖检查
npm run test:e2e:preflight

# 跑全套（前置检查 → 启动 → smoke 5a + 5b）
npm run test:e2e
# 与上一条等价的别名
npm run test:e2e:smoke

# 仅跑 P10-5a（启动 + 登录 + 抵达主壳层）
npm run test:e2e:smoke:5a

# 仅跑 P10-5b（sidecar 消息链路 + abort 双向锁）
npm run test:e2e:smoke:5b

# 仅跑 Office pptx 保存冒烟（打开 → 改 → 保存 → 重开校验）
npm run test:e2e:office

# 仅跑 docx 修订和大文档（两份 spec）
npm run test:e2e:docx

# 仅跑主窗口最小化 → 恢复回归（最小化即闪退）
npm run test:e2e:minimize
```

Office 冒烟的前提：账号登录后有当前项目或已配置项目主目录（夹具建在那里，
文件名 `e2e-office-smoke-<时间戳>.pptx`，结束后删除）；编辑器打开走对话里路径的
右键「内置编辑器」，所以会在当前对话里发一条只含夹具路径的消息（fake LLM 通道）。

docx 用例的前提相同，另有几点：

- 夹具不走宿主命令（docx 没有「新建」命令），由 `helpers/docx-fixture.mjs` 在 Node 里拼好直接写到
  项目目录，文件名 `e2e-office-docx-<review|large>-<时间戳>.docx`，结束后删除。没有加产品侧测试钩子，
  操作全部走界面上的控件，断言以落盘文件解包后的 `word/document.xml`、`word/comments.xml` 为准。
- `office-docx-review.spec.mjs` 的 6 条用例共用一份文件，按顺序执行，前一条失败后面的结果没有意义。
  「撤销越过保存点」比的是文件哈希：保存后撤销，文件必须和保存前逐字节相同；重做后和保存后相同。
- `office-docx-large.spec.mjs` 不设性能门槛，只把「打开到分完 100 页」和「Ctrl+S 到保存收尾」的耗时
  打到日志里（`[docx-large]` 开头），超过 120 秒按失败算。
- 同一份夹具生成逻辑也被 `office-worker/docx-review-large.test.mjs` 用来测读写（vitest，不启动应用）。
- 界面文案（「带标记」「最终版」「接受」「全部接受」等）写在 `helpers/selectors.mjs` 的 `DOCX_E2E`，
  与 `src/i18n/locales/zh-CN/editor.json` 同值，改文案时两边一起改。

`npm run test:e2e` 会先执行 `preflight.mjs`，任何 FAIL 都会阻断后续 wdio
启动。`onPrepare` 阶段调 `npm run tauri -- build --debug --no-bundle`
增量编译 debug 二进制（首次约 2~5 min），随后 spawn `tauri-driver` 并启动
WebDriver 会话。

## smoke 主壳层断言（第三轮评审 finding 1 收口）

`specs/smoke.spec.mjs` 不再以 "登录页文案消失" 作为通过条件，而是：

1. **正向锚点**：等待 `AppLayout` 默认 chat tab 必现的 "新建对话" 按钮文案
   （`MAIN_SHELL_ANCHOR`）。该文案与 LoginPage / sidecar lifecycle 分支 /
   服务器异常分支 / OnboardingWizard 完全互斥。
2. **fail-fast 失败态**：在等待窗口中如检测到下列 BLOCKING 文案，立刻
   抛错失败而非空耗超时：
   - `本地 Sidecar 不可用`（sidecar lifecycle = failed）
   - `无法连接到任何服务器`（apiClient.initialize 全部失败）
   - `初始化 StablEdge`（OnboardingWizard 弹出，首次启动）
3. **合法过渡态**：`正在启动本地 Sidecar...` / `加载配置中...` /
   `正在连接服务器...` 不计入失败，给 sidecar / config 收敛时间，最长
   等待 120s。
4. **正反双向锁**：抵达主壳层后再校验 LoginPage 文案确实卸载，避免 DOM
   异常下两层同时渲染被误判通过。

## 范围与不做项

- P10-5a 不触发 agent / chat / sidecar 流式请求；不点击"新建对话"按钮。
- P10-5b 仅触发 fake 通道（`STABLEDGE_E2E_FAKE_LLM=1`），**不**调用真实 LLM /
  外网后端；fake 通道刻意绕过 LangGraph、tool registry、`prepare_invocation`
  ContextVar、scope guard 等真实路径——这些都是 P10-5b 范围**之外**的，留
  给后续 sidecar 集成测试切片。
- 不接入 CI required job：本仓库当前没有 CI workflow 文件，P10-5a / P10-5b
  都只承诺"本地可一键复跑"。CI 接入由 P8-6 完整 CI 切片统一拍板。

## P10-5b sidecar 测试通道（`STABLEDGE_E2E_FAKE_LLM`）

[helpers/env.mjs](helpers/env.mjs) 的 `buildE2eEnv()` 自动把
`STABLEDGE_E2E_FAKE_LLM=1` 注入到 wdio onPrepare / tauri-driver / 应用二进制
的子进程 env，再由 [`src-tauri/src/sidecar/manager.rs::start`](../src-tauri/src/sidecar/manager.rs)
透传给 sidecar；sidecar
[`stream_routes_fake.py`](../python/app/api/agent/stream_routes_fake.py) 据此
打开 `/api/v1/agent/stream` 的 fake 分叉：发出 `status` →
`p10-5b-fake-token-1..5`（每帧 250ms）→ `done`，cancel 命中即立刻 emit
`done.reason="aborted"` 并 return。

**生产守门**：`FAKE_E2E_MODE` 严格按 `STABLEDGE_E2E_FAKE_LLM == "1"` 比较；
sidecar 启动期 `app.main` 一次性 `logging.warning` 留痕。生产部署任何情况
下都不应该看到该 warn——一旦看到说明运行环境被注入了测试 env，必须立刻
停服排查。`npm run dev` / 普通用户启动二进制时该变量不存在，sidecar 走真
生产路径，行为字节级不变。

## P10-5b abort 链路强判据（评审收口 finding 1 / 2 / 3）

[specs/sidecar-stream.spec.mjs](specs/sidecar-stream.spec.mjs) 经两轮评审
共三个 finding 收口后，强判据从"停止按钮消失"升级为"sidecar 真发的
aborted done 帧端到端命中前端 dataset"，host 自合成兜底无法蒙混。

### finding 1（第一轮）：UI 副作用绕不过

`chatStore.stopStreaming` 是同步路径（解绑主 listener + `set({ isStreaming: false })`
一气呵成），即便 host `agent_abort_stream` / sidecar `/cancel` / fake
abort 帧任一环失败，UI 副作用也会发生，spec 会**假绿**。

→ 新增旁路 listener
[`useAgentStreamE2eObserver`](../src/app/shell/useAgentStreamE2eObserver.ts)
（在 [`AppShell`](../src/app/shell/AppShell.tsx) 顶层挂载），与 `chatStore`
主 listener **解耦**地订阅 `EVENT.HOST.AGENT_STREAM`，把 `done` 终结帧的
关键字段写到 `<body data-e2e-last-stream-event>`。stopStreaming 解绑主
listener 不影响本通道。

### finding 2（第二轮）：host 自合成兜底无法被 spec 区分

第一轮强判据 `reason==="aborted"` 仍假绿——Tauri host 的 SSE 转发循环在
abort 分支会**自合成** `done.reason="aborted"` 然后立即 break，sidecar
`/cancel` 失败 / fake stream 没 emit aborted done 时 spec 看到的依然是
host 兜底帧。

→ 三处协同修正：

1. sidecar fake 路径的 aborted done 帧打上 `e2e_fake_sidecar=true` 字段
   （`_FAKE_ABORTED_DONE_FRAME`），生产路径 `_ABORTED_DONE_FRAME` 与 host
   `emit_abort_done` 自合成帧都**不**带；
2. host `stream.rs::agent_send_message` 在 `STABLEDGE_E2E_FAKE_LLM=="1"`
   模式下，abort 分支**不**立刻 synth + break，而是进入宽限期
   `E2E_ABORT_SIDECAR_GRACE=2s`，继续读 chunk 等 sidecar 自然 emit
   `_FAKE_ABORTED_DONE_FRAME` 由 SSE 转发到前端；超时回落到自合成（不带
   标记），spec 此时主动 timeout 而非假绿。生产路径（env 不为 `"1"`）
   保持"立即 synth + break"，行为字节级不变；
3. spec 强判据升级为 `reason="aborted" && e2eFakeSidecar===true`。

```js
await browser.waitUntil(
  async () => {
    const snap = await readLastStreamEventSnapshot();
    return (
      snap?.type === "done" &&
      snap?.reason === "aborted" &&
      snap?.e2eFakeSidecar === true && // ← host 自合成不带，无法蒙混
      typeof snap?.streamId === "string" &&
      snap.streamId.length > 0
    );
  },
  { timeout: STREAM_ABORTED_DONE_TIMEOUT_MS },
);
```

链路任一环失败均不会假绿——五环 + 一回路完整可观察：(a) host abort →
slot tx.send → /cancel HTTP；(b) sidecar `cancel_event.set()`；(c) fake
stream 在 yield 边界 emit 带标记的 abort 帧；(d) host SSE 转发循环把帧
emit 到前端；(e) 旁路 listener 把帧落到 dataset；回路是宽限超时由 host
合成兜底（不带标记）让 spec timeout 失败而非 hang。

### finding 3（第二轮）：error.message 不应落到全局 dataset

第一轮的旁路 hook 会把 `error.message`（来自 sidecar `str(e)` 异常正文，
可能含路径 / 用户输入 / 凭据片段）写入 dataset，与"隐私零泄漏"承诺矛盾。
abort 主断言又只走 `done` 路径，`error` 帧根本不需要被观察。

→ 收紧旁路通道契约：

- dataset key 集合严格收敛到 `type` / `streamId` / `reason` /
  `e2eFakeSidecar` 四字段；
- hook 故意只观察 `done` 帧，`error` 帧整体**不**写 dataset；
- `message` / `content` / `text` 等任何用户内容字段都不会触达观察通道；
- 单测增 "字段集合字面量锁" + "防御性拒绝 truthy 但非 true 输入" 等共
  11 个 case 锁死契约。

### 生产安全性总结

旁路通道仅写四个字面量字段（不含 token / 用户消息正文 / status 文本 /
error message），dataset 是单向输出通道（业务代码无人读取），删除该
attribute 不影响产品。每帧 O(1) 字符串赋值，开销可忽略。Hook 行为由
[`useAgentStreamE2eObserver.test.tsx`](../src/app/shell/useAgentStreamE2eObserver.test.tsx)
11 个 case + abort grace helper 由
[`abort_grace.rs::tests`](../src-tauri/src/commands/agent/abort_grace.rs)
2 个 case 锁住；env 严格匹配 `"1"`、宽限期 1s ≤ value ≤ 3s 都是字面量
锁，避免常量漂移破坏 spec 判据。
