# GUI 壳协议 v1

给想**自己做一个 StablEdge 图形界面**的人：你的程序（下称「壳」）拉起一个子进程，经它的 stdin / stdout 收发一行一个 JSON，就能登录、列对话、发消息、看流式回复、回答审批卡和提问卡。对话、登录态和设置都和 StablEdge 图形版共用。

思路和 Codex CLI 的 `app-server`、Claude Code 的 `stream-json` 一样；线上格式就是 [桥协议](桥协议.md) 的一个子集（核心集），不是另一套协议。

<!-- generated:app-shell-version:begin -->
- 协议版本：`1.8.0` 起（壳发 `client_protocol_version: "1.8.0"`）
- 能力串：`app_shell.v1`（`hello` 应答的 `host.capabilities` 里没有它，就当宿主不支持本协议）
- 核心集：17 个方法、6 个事件、10 种帧
- 图片附件上限：每次 `turn.send` 最多 10 张（超了回 `TUI_BRIDGE_TOO_MANY_ATTACHMENTS`），每张最多 20 MiB（20971520 字节，超了回 `TUI_BRIDGE_ATTACHMENT_TOO_LARGE`）
<!-- generated:app-shell-version:end -->

机读 schema（JSON Schema 2020-12）：[`app-shell/schema/app-shell-v1.schema.json`](app-shell/schema/app-shell-v1.schema.json)，也可以运行 `stabledge-tui app-server --print-schema` 取到同一份。它由手写的真相源 [`app-shell/app-shell-v1.source.json`](app-shell/app-shell-v1.source.json) 经 `npm run codegen:app-shell` 生成，下面带「生成」标记的表格也是；改协议改真相源，不要手改生成产物。

## 1. 快速开始

1. 拉起转发器，stdin 和 stdout 都接管道：

   | 入口 | 适合 |
   |---|---|
   | `agent-desktop --app-server` | 装了图形版的机器。Windows 上它是 GUI 子系统程序，用管道拉起**不会弹控制台窗口**，推荐用它。 |
   | `stabledge-tui app-server` | 纯终端版。它是控制台程序：Windows 上的图形壳拉它要加 `CREATE_NO_WINDOW`，否则会闪一个黑窗。 |

   转发器先找已经在跑的 StablEdge；没有才拉起一个（图形版入口拉起的宿主直接进托盘、不弹主窗口），而且同一时间只会拉起一个。

   命令行：`stabledge-tui app-server [--no-spawn] [--print-schema]`（`app-server` 必须是第一个参数）；`agent-desktop --app-server [--print-schema]`。`--no-spawn` 是只连已在跑的宿主、不拉起；`--print-schema` 是把机读 schema 写到 stdout 后退出。

   实现细节（写壳时不用管，排查时有用）：转发器用一次短连接 `hello` 探宿主是否活着，宿主回版本不兼容也算活着，拒绝留给壳自己的 `hello` 拿到；每个转发器最多拉起一次宿主，多个转发器之间靠桥文件旁边的 `app-server-spawn.lock` 串行（超过 90 秒算残留）。

2. 第一行发 `hello`，**不带 `token`**（转发器替你填）：

   ```json
   {"id": 1, "method": "hello", "params": {"client_protocol_version": "1.8.0", "client_info": {"name": "my-shell", "version": "0.1.0"}}}
   ```

   应答里 `host.capabilities` 要有 `app_shell.v1`，没有就是宿主太旧，提示用户升级。`auth.logged_in` 为 `false` 时先走 `auth.login`。

3. 之后按方法调用。发消息用 `turn.send`，它很快回 `stream_id`；回复内容以 `stream` 推送陆续到达，最后一条是 `turn_end`。

4. 结束时关掉转发器的 stdin，它以退出码 0 退出。**关 stdin 就等于中止这条连接上还没跑完的轮次。**

完整可运行的例子见 [§9](#9-示例壳)。

在控制台里直接运行这两个命令（stdin / stdout 不是管道或文件）时，转发器只在 stderr 提示一句「只能由程序通过管道启动」，以退出码 6 退出，不会挂住等输入。

## 2. 消息格式

一行一个 JSON 对象（UTF-8，`\n` 结尾），双向都是，细节见桥协议 §2.3。

| 方向 | 形状 |
|---|---|
| 请求（壳 → 宿主） | `{"id": 7, "method": "threads.list", "params": {"limit": 10}}` |
| 应答（宿主 → 壳） | `{"id": 7, "result": …}` 或 `{"id": 7, "error": {"code", "message", "message_key?", "params?"}}` |
| 推送（宿主或转发器 → 壳） | `{"event": "turn_end", "data": {…}}`，没有 `id` |

和 JSON-RPC 2.0 的差别，壳作者最容易踩的三处：

- **`id` 必须是非负整数。** 很多 JSON-RPC 库默认发字符串 id，宿主会回 `id: 0` 的 `TUI_BRIDGE_BAD_REQUEST`。`0` 留给「请求本身解析不了」的错误应答，建议从 1 起递增。
- `error.code` 是字符串（如 `TUI_BRIDGE_TURN_BUSY`），不是整数码。程序判断只看 `code`；`message` 是按宿主界面语言渲染好的一句话，可以直接给用户看。
- 宿主忽略请求顶层不认识的字段，所以带上 `"jsonrpc": "2.0"` 也没关系。

其他规则：

- 宿主并发处理请求，应答的先后不一定等于请求的先后，按 `id` 配对。
- **`stream` 推送可能比 `turn.send` 的应答先到**：壳要先按 `stream_id` 暂存，拿到应答再认领。
- 判断规则：有 `event` 字段的是推送，否则是应答。不认识的事件、帧类型、字段、枚举值一律忽略。
- 转发器的 stdout 上只有协议帧；它自己的日志只写 stderr（每行带 `[app-server]` 前缀），而且不记任何一行正文。

## 3. 概念对应

| StablEdge | Codex app-server | Claude Code stream-json |
|---|---|---|
| 对话 `thread_id` | thread | session |
| 一轮 `stream_id`（`turn.send` 返回） | turn | 一次 query |
| 一次工具调用 `call_id`，或一段模型输出 `model_iteration_id` | item | content block |
| `stream` 帧 `tool_permission_request` + `turn.approve` | 服务端审批请求 | `control_request` / `can_use_tool` |
| `stream` 帧 `ask_user_question` + `turn.answer` | 用户输入请求 | `AskUserQuestion` |
| `turn_end` | turn completed | `result` |

本协议**没有反向请求**：审批和提问都是 `stream` 推送里的一帧，壳调普通方法回答。宿主现有的超时（帧里的 `timeout_seconds`）、`scope`、「先答者生效」都照用：同一张卡别处（例如图形版）先答了，`turn.approve` / `turn.answer` 回 `success: false`。

## 4. 方法（核心集）

只列核心集。参数和应答字段带 `?` 的可省略；完整字段见 schema，含义细节见桥协议 §4。桥里其余的方法照样能调，但属于「扩展，按需」，不在本协议的兼容承诺里；宿主不认识的方法回 `TUI_BRIDGE_UNKNOWN_METHOD`，按「功能不可用」处理。

<!-- generated:app-shell-methods:begin -->
| 方法 | 做什么 | 参数 | 应答 |
|---|---|---|---|
| `hello` | 握手，必须是第一条。走 stdio 转发器时不带 token，由转发器填上。 | `token?`、`client_protocol_version?`、`client_info?` | `protocol_version`、`min_client_protocol_version`、`app_version`、`headless?`、`auth`、`home?`、`update?`、`ui_locale?`、`threads_changed?`、`host?` |
| `auth.status` | 当前登录状态。 | 见 `Empty` | 见 `AuthStatus` |
| `auth.login` | 账号密码登录；多企业账号回 needs_company，接着在同一连接上调 auth.select_company。 | `username`、`password`、`company?`、`session_days?` | 见 `LoginOutcome` |
| `auth.select_company` | 多企业账号登录到一半时选企业。 | `company` | 见 `LoginOutcome` |
| `auth.logout` | 退出登录；账号是宿主全局的，所有连接和图形版都会变成未登录。 | 见 `Empty` | `cleared` |
| `threads.list` | 最近的对话，按更新时间从新到旧。 | `limit?` | 数组，每项：`id`、`title`、`updated_at`、`msg_count?`、`workspace_uuid?`、`busy?`、`mode?` |
| `threads.create` | 新建一条空对话（图形版侧栏同步出现）。 | `workspace?`、`title?` | `id`、`workspace_uuid?` |
| `threads.messages` | 一条对话的历史，精简成段，取最后 limit 段；next_before 往前翻页。 | `thread_id`、`limit?`、`before?` | `segments`、`omitted`、`model?`、`next_before?`、`has_more?` |
| `workspaces.list` | 已登记的项目。 | 见 `Empty` | 数组，每项：`uuid`、`name`、`path?`、`kind?` |
| `workspaces.open` | 把一个本机目录登记成项目。 | `path`、`name?` | `uuid`、`name`、`path` |
| `models.list` | 当前账号可用的模型，以及某条对话当前的模型和思考强度。 | `thread_id?` | `keys`、`current?`、`current_effort?`、`items` |
| `thread.model.set` | 给对话换模型，可顺带换思考强度。 | `thread_id`、`model`、`effort?` | `model`、`effort?` |
| `turn.send` | 发一句话，起一轮；很快返回 stream_id，内容随后以 stream 推送到达，最后是 turn_end。 | `thread_id`、`text`、`model?`、`effort?`、`mode?`、`display_text?`、`attachments?` | `stream_id`、`thread_id`、`model`、`effort?`、`mode?` |
| `turn.approve` | 回答审批卡（stream 帧 tool_permission_request）。 | `approval_id`、`approved`、`tool_name?`、`scope?` | 见 `SubmitResult` |
| `turn.answer` | 回答提问卡（stream 帧 ask_user_question）。 | `question_id`、`answers` | 见 `SubmitResult` |
| `turn.abort` | 中止正在跑的一轮；不论结果，最后都会推 turn_end。 | `stream_id` | `found`、`accepted`、`final_state` |
| `changes.list` | 对话自上次「保留」以来改过的全部文件。 | `thread_id` | 数组，每项：见 `ChangedFile` |
<!-- generated:app-shell-methods:end -->

表里用到的公共定义：

<!-- generated:app-shell-defs:begin -->
| 定义 | 字段 |
|---|---|
| `AuthStatus` | `logged_in`、`username?`、`principal_kind?`、`company_uuid?`、`company_name?`、`must_change_password?`、`restore?`、`credential_store?` |
| `NeedsCompany` | `needs_company` |
| `LoginOutcome` | 见 `AuthStatus` 或 见 `NeedsCompany` |
| `HomeStatus` | `configured`、`path?`、`availability?` |
| `UpdatePolicy` | `force_update?`、`latest_version?`、`download_url?`、`install_source?`、`channel?`、`check_failed?`、`without_package?`（或 `null`） |
| `ChangedFile` | `path`、`kind`、`added`、`removed`、`binary` |
| `Attachment` | `path`、`name?`、`mime_type?` |
| `SubmitResult` | `success` |
| `Empty` | 无 |
| `ErrorObject` | `code`、`message`、`message_key?`、`params?` |
<!-- generated:app-shell-defs:end -->

### 4.1 登录

`auth.login {username, password}` 回登录态；账号属于多个企业时回 `{needs_company: [{index, uuid, name}]}`，让用户选，再在**同一连接**上调 `auth.select_company {company}`。密码只进不出，宿主不写日志。账号是宿主全局的：一处登录、登出，所有连接和图形版都跟着变，并收到 `auth_changed`。

### 4.2 发消息和图片附件

```json
{"id": 9, "method": "turn.send", "params": {"thread_id": "thread-…", "text": "看看这张图", "attachments": [{"path": "C:\\Users\\me\\Desktop\\a.png"}]}}
```

- `attachments` 现在**只收图片**：`path` 是本机绝对路径；`name` 不给就用文件名；`mime_type` 不给就按扩展名推断。图片由宿主按模型的预算压缩后再发。
- **硬上限**（数值见本文开头）：张数超了回 `TUI_BRIDGE_TOO_MANY_ATTACHMENTS`（`message_key` 是 `tui:bridge.attachmentTooMany`，`error` 另带 `limit`，单位张）；某张文件超了回 `TUI_BRIDGE_ATTACHMENT_TOO_LARGE`（`message_key` 是 `tui:bridge.attachmentTooLarge`，`error` 另带 `path` 和 `limit`，单位字节，按压缩前的原文件算）。超限时这一轮不起、什么都没写。壳最好在发之前自己先挡住。
- 宿主只读不写这些文件。路径不是绝对路径、文件不存在、不是普通文件、不是图片，都回 `TUI_BRIDGE_BAD_REQUEST`（`message_key` 分别是 `tui:bridge.attachmentNotAbsolute`、`attachmentNotFound`、`attachmentNotImage`，`params.path` 是那条路径）。`attachments` 不是数组、或某一项缺字符串 `path` 时也回 `TUI_BRIDGE_BAD_REQUEST`，`message_key` 是 `tui:bridge.attachmentsInvalid`。
- 模型能不能看图看 `models.list` 每项的 `capabilities.is_multimodal`。
- PDF、表格等一般文件暂不支持附件；可以把路径写进 `text`，Agent 会用文件工具去读。
- 同一条对话同一时间只跑一轮：别处正在跑时回 `TUI_BRIDGE_TURN_BUSY`，什么都没写。

### 4.3 中止

`turn.abort {stream_id}`。不论 `final_state` 是什么，最后都会到一条 `turn_end`，以它为准。转发器的 stdin 关掉也会中止这条连接起的所有轮次。

## 5. 事件（核心集）

一轮是否结束只看 `turn_end`。下表以外的推送一律忽略。

<!-- generated:app-shell-events:begin -->
| 事件 | 谁推 | 什么时候 | `data` |
|---|---|---|---|
| `stream` | 宿主 | 本连接发起的那一轮的一帧流式内容；data.type 是帧类型（见帧表），按 stream_id 归属。 | `type`、`stream_id`、`stream_thread_id?` |
| `turn_end` | 宿主 | 一轮真正结束（转录已保存、改动已统计）。判断一轮结束只看它。 | `stream_id`、`thread_id`、`error`、`changed` |
| `threads_changed` | 宿主 | 对话在别处被改了（图形版、手机、别的壳，也包括本连接自己）；不带正文，按需重拉。 | `thread_id?`、`kinds` |
| `auth_changed` | 宿主 | 登录态变了（别处登录、登出、会话失效）；data 同 auth.status。 | 见 `AuthStatus` |
| `update_policy` | 宿主 | 更新策略变了；data 同 hello 的 update。 | 见 `UpdatePolicy` |
| `ui_locale_changed` | 宿主 | 界面语言变了；壳可以跟着换，也可以忽略。 | `ui_locale` |
| `app_server.host_lost` | 转发器 | 宿主断开（退出或重启）。转发器推完这一条就退出（EXIT_HOST_LOST），要不要重新拉起由壳决定。 | `reason` |
<!-- generated:app-shell-events:end -->

`stream` 只推给发起这一轮的连接，其余是广播。别处（图形版、手机、别的壳）发起的轮次，本连接只收到 `threads_changed`，按需重拉 `threads.messages`。

## 6. stream 帧（核心集）

`stream` 事件的 `data.type`。每帧都带 `stream_id` 和 `stream_thread_id`；下表以外的帧（如 `todo_update`）不认识就忽略。

<!-- generated:app-shell-frames:begin -->
| `type` | 对应概念（Codex / Claude） | 字段 |
|---|---|---|
| `token` | Codex agentMessage delta；Claude text_delta | `content`、`model_iteration_id?` |
| `thinking` | Codex reasoning delta；Claude thinking | `content`、`model_iteration_id?` |
| `token_retract` | （无对应）撤回这次迭代已显示的正文 | `model_iteration_id?`、`scope?` |
| `tool_start` | Codex item started（工具）；Claude tool_use | `tool`、`call_id`、`input?` |
| `tool_result` | Codex item completed（工具）；Claude tool_result | `tool?`、`call_id`、`output?`、`executed?` |
| `file_output` | Codex 文件类 item | `file_name`、`title?`、`stored_path?` |
| `tool_permission_request` | Codex 审批请求；Claude can_use_tool。用 turn.approve 回答 | `approval_id`、`tool_name`、`tool_input?`、`session_key?`、`turn_wide_allowed?`、`timeout_seconds?`、`timeout_category?`、`kind?` |
| `ask_user_question` | Codex 用户输入请求；Claude AskUserQuestion。用 turn.answer 回答 | `question_id`、`questions`、`timeout_seconds?` |
| `error` | Codex error 通知；Claude error | `message`、`code?` |
| `done` | Codex turn completed；Claude result。一轮是否结束仍以 turn_end 为准 | `reason?` |
<!-- generated:app-shell-frames:end -->

处理要点：

- `token`：同一 `model_iteration_id` 的 `content` 顺序拼接。`token_retract` 撤回这次迭代已显示的正文；`scope: "attempt"` 时连工具调用一起撤。
- `tool_start` 按 `call_id` 开一个工具条目，`tool_result` 按 `call_id` 补上结果；`tool_result` 也可能单独出现（被拦下的调用）。
- `tool_permission_request`：用 `turn.approve {approval_id, approved, tool_name, scope}` 回答，`scope` 是 `once` / `category` / `turn`（`turn_wide_allowed` 为 `false` 时不要给 `turn`）。`timeout_seconds` 秒内没回答按超时处理，工具不执行；`0` 表示不限时。
- `ask_user_question`：用 `turn.answer` 回答，`answers[].question_id` 填 `questions[].id`。`input_kind: "credential"` 的题要用户输入凭据，**壳不要收集**，留空即可。
- `done` 只表示流结束，一轮是否结束仍以 `turn_end` 为准。

## 7. 错误码和退出码

<!-- generated:app-shell-errors:begin -->
| 错误码 | 谁回 | 含义与处理 | 转发器随后的退出码 |
|---|---|---|---|
| `APP_SERVER_HOST_UNAVAILABLE` | 转发器 | 拉不起宿主，或者超时没等到桥文件。把 message 给用户看；转发器随后退出，不要立刻重新拉起。 | `3` |
| `APP_SERVER_HELLO_REQUIRED` | 转发器 | 壳发的第一行不是 hello。壳的缺陷，按协议先发 hello；转发器回完这一条就退出。 | `2` |
| `TUI_BRIDGE_UNAUTHORIZED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_BAD_REQUEST` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_UNKNOWN_METHOD` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_NOT_READY` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_LOGIN_FAILED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_LOGIN_THROTTLED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_NO_COMPANY` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_NO_PENDING_LOGIN` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_LOGOUT_FAILED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_NO_MODEL` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_NOT_FOUND` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_STORAGE_FAILED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_UPDATE_REQUIRED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_PROTOCOL_TOO_OLD` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_PROTOCOL_TOO_NEW` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_MODE_UNSUPPORTED` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_TURN_BUSY` | 宿主 | 照桥协议 §7 处理 | — |
| `TUI_BRIDGE_TOO_MANY_ATTACHMENTS` | 宿主 | turn.send 一次最多几张图片；超了回 TUI_BRIDGE_TOO_MANY_ATTACHMENTS，error 另带 limit（张数），什么都没写。 | — |
| `TUI_BRIDGE_ATTACHMENT_TOO_LARGE` | 宿主 | 每张图片文件最多多少字节（压缩前的原文件）；超了回 TUI_BRIDGE_ATTACHMENT_TOO_LARGE，error 另带 path 和 limit（字节），什么都没写。 | — |
<!-- generated:app-shell-errors:end -->

转发器回错误码时，应答的 `id` 取壳那一行的 `id`，解析不了时取 `0`。

转发器的退出码：

<!-- generated:app-shell-exit-codes:begin -->
| 退出码 | 常量 | 含义 |
|---|---|---|
| `0` | `EXIT_OK` | stdin 读到 EOF，正常结束（这条连接起的轮次随之中止）。 |
| `2` | `EXIT_HELLO_REQUIRED` | 第一行不是 hello。 |
| `3` | `EXIT_HOST_UNAVAILABLE` | 宿主拉不起来或连不上。 |
| `4` | `EXIT_HOST_LOST` | 宿主断开（已先推 app_server.host_lost）；壳可以重新拉起转发器。 |
| `5` | `EXIT_HANDSHAKE_REJECTED` | 握手被拒：令牌重试一次后仍不对，或协议版本不兼容。 |
| `6` | `EXIT_NOT_PIPED` | stdin / stdout 不是管道或文件（在控制台里直接运行）；提示写在 stderr。 |
<!-- generated:app-shell-exit-codes:end -->

握手时宿主回 `TUI_BRIDGE_UNAUTHORIZED`（多半是宿主刚重启过），转发器会重读桥文件再试一次；`PROTOCOL_TOO_OLD` / `PROTOCOL_TOO_NEW` 不重试。两种最后都把宿主的应答原样转给壳，再以退出码 5 退出。

## 8. 安全和兼容

安全：

1. 只在本机：stdio 方式不开任何网络端口；宿主本身只监听 `127.0.0.1`。
2. 令牌不出转发器：壳的 `hello` 不带 `token`，带了也会被换掉。
3. 协议里没有方法会返回访问令牌、刷新令牌、API Key 或模型供应商的密钥。
4. 没有「自动全部允许」的开关：壳要自动放行，只能逐张卡调 `turn.approve`，宿主照常先按图形版里的审批规则过滤。
5. 附件宿主只读不写；张数和单张大小有硬上限（§4.2），宿主不信任壳给的数量和文件。

兼容：

- 次版本只做加法，主版本才做不兼容的改动（桥协议 §11）。
- 主版本 1 期间，核心集的方法、参数、应答字段、事件、帧类型、错误码和退出码不删、不改含义；要废弃先标「已废弃」，至少保留一个次版本。
- 壳判断功能看 `app_shell.v1` 这样的能力串，不看 `app_version`；忽略不认识的字段、事件、帧和枚举值。

**进阶：直连 TCP。** 想挂到已经在跑的宿主、又不想经转发器的壳，可以照桥协议 §2 读桥文件、连回环端口，`hello` 自己带 `token`。令牌等同于本机登录态：不要打印、上传或写进日志。

## 9. 示例壳

[`examples/app_shell_min.py`](examples/app_shell_min.py)，只用 Python 标准库：拉起转发器、检查 `app_shell.v1`（没有就以退出码 5 退出）、新建对话、发一句话、流式打印，遇到审批卡和提问卡在终端里问用户。

<!-- generated:app-shell-example:begin -->
```python
"""StablEdge GUI 壳协议最小示例：经 stdio 拉起 app-server，发一句话，流式打印回复，遇到审批卡、提问卡问用户。

用法：python app_shell_min.py 帮我在桌面建一个 hello.txt
只用标准库。APP_SERVER 换成你机器上的命令：图形版 agent-desktop --app-server（Windows 上推荐，不弹控制台），
纯终端版 stabledge-tui app-server。协议说明见 docs/GUI壳协议.md。
"""
import json
import subprocess
import sys

APP_SERVER = ["stabledge-tui", "app-server"]
PROTOCOL_VERSION = "1.8.0"
CAPABILITY = "app_shell.v1"
EXIT_NOT_SUPPORTED = 5  # 宿主不支持壳协议（hello 应答里没有 app_shell.v1）
HOST_LOST_EVENT = "app_server.host_lost"
# stabledge-tui 是控制台程序：GUI 壳在 Windows 上拉它要加 CREATE_NO_WINDOW，否则会闪黑窗
SPAWN_FLAGS = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0


class Shell:
    def __init__(self):
        self.proc = subprocess.Popen(
            APP_SERVER, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            text=True, encoding="utf-8", creationflags=SPAWN_FLAGS,
        )
        self.last_id = 0  # id 必须是非负整数，不能用字符串
        self.pending = []  # 等应答时先收下的推送（stream 可能比 turn.send 的应答先到）

    def send(self, method, params):
        self.last_id += 1
        self.proc.stdin.write(json.dumps({"id": self.last_id, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        return self.last_id

    def read(self):
        line = self.proc.stdout.readline()
        if not line:
            sys.exit(f"app-server 退出了（退出码 {self.proc.wait()}）")
        msg = json.loads(line)
        if msg.get("event") == HOST_LOST_EVENT:
            sys.exit(f"宿主断开了：{msg['data'].get('reason')}")
        return msg

    def call(self, method, params):
        want = self.send(method, params)
        while True:
            msg = self.read()
            if "event" in msg:
                self.pending.append(msg)
            elif msg.get("id") == want:
                if "error" in msg:
                    sys.exit(f"{method} 失败：{msg['error']['code']} {msg['error']['message']}")
                return msg["result"]

    def next_event(self):
        while not self.pending:
            msg = self.read()
            if "event" in msg:  # 其余是 turn.approve 之类的应答，这里不关心
                self.pending.append(msg)
        return self.pending.pop(0)


def approve(shell, data):
    print(f"\n[审批] {data['tool_name']}：{json.dumps(data.get('tool_input'), ensure_ascii=False)[:200]}")
    ok = input("允许这一次？[y/N] ").strip().lower() == "y"
    shell.send("turn.approve", {"approval_id": data["approval_id"], "approved": ok,
                                "tool_name": data["tool_name"], "scope": "once"})


def answer(shell, data):
    answers = []
    for question in data["questions"]:
        if question.get("input_kind") == "credential":
            text = ""  # 凭据不在壳里收集，留空让 Agent 换别的办法
        else:
            text = input(f"\n[提问] {question['question']} ").strip()
        answers.append({"question_id": question["id"], "selected": [], "free_text": text})
    shell.send("turn.answer", {"question_id": data["question_id"], "answers": answers})


def main():
    text = " ".join(sys.argv[1:]) or "你好"
    shell = Shell()
    hello = shell.call("hello", {"client_protocol_version": PROTOCOL_VERSION,
                                 "client_info": {"name": "app-shell-min", "version": "1"}})
    if CAPABILITY not in (hello.get("host") or {}).get("capabilities", []):
        print(f"这个 StablEdge 不支持 GUI 壳协议（没有 {CAPABILITY}），请升级", file=sys.stderr)
        sys.exit(EXIT_NOT_SUPPORTED)
    if not hello["auth"].get("logged_in"):
        sys.exit("StablEdge 还没登录，请先登录")
    thread = shell.call("threads.create", {"title": "壳协议示例"})
    turn = shell.call("turn.send", {"thread_id": thread["id"], "text": text})
    while True:
        event = shell.next_event()
        data = event.get("data") or {}
        if data.get("stream_id") != turn["stream_id"]:
            continue  # 广播、别的轮次、不认识的事件：忽略
        kind = data.get("type")
        if event["event"] == "stream" and kind == "token":
            print(data.get("content", ""), end="", flush=True)
        elif event["event"] == "stream" and kind == "tool_permission_request":
            approve(shell, data)
        elif event["event"] == "stream" and kind == "ask_user_question":
            answer(shell, data)
        elif event["event"] == "turn_end":
            print()
            if data.get("error"):
                sys.exit(f"这一轮出错：{data['error']}")
            shell.proc.stdin.close()  # 关 stdin：app-server 以退出码 0 退出；轮次没跑完时会被中止
            return


if __name__ == "__main__":
    main()
```
<!-- generated:app-shell-example:end -->
