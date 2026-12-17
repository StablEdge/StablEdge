# 事件登记册

本文是 `stabledge_desktop` 当前事件体系的集中登记册，用于回答三个问题：

1. 现在到底有哪些事件已经存在。
2. 这些事件是谁发的、谁该监听、payload 长什么样。
3. 哪些事件属于目标态规划，当前**还没有实现**。

适用范围：

- 宿主（Rust）通过 Tauri `AppHandle::emit*` / `emit_to` 发往前端的事件。
- 前端通过 `@tauri-apps/api/event` 自发自听、用于跨窗口同步的事件。
- sidecar 与前端之间的跨进程通知治理约束。

不在本文覆盖范围内的内容：

- HTTP / SSE API 契约：见 `工程化落地标准.md`。
- 用户数据清理语义：见 `data-lifecycle.md`。

## 1. 治理规则

1. 所有跨进程/跨窗口 `event` 必须先登记到本文，再进入代码。
2. 事件按来源分三类治理：
   - **宿主 → 前端**：允许，是桌面端跨进程通知主干。
   - **前端内部**：允许，但必须注明“宿主不消费、sidecar 不感知”。
   - **sidecar → 前端**：原则上禁止；如需通知，必须先回宿主，再由宿主 emit。
3. 事件 payload 必须是稳定、可序列化的结构；不允许只靠口头约定字段名。
4. 新增事件时，至少同步更新：
   - 本文；
   - 监听侧调用点；
   - 如涉及跨进程，更新 `工程化落地标准.md` 中对应约束。

P5 可观测性补充：setup 期 fatal（`SCOPE_PATH_MIGRATION_FAILED` / `UI_PREF_SCHEMA_MIGRATION_FAILED` / `RESOURCE_SIDECAR_BINARY_MISSING`）不登记为事件。它们发生时正常前端监听链路可能尚未可用，事件会丢失；宿主只渲染 startup failure 引导页并写结构化日志；前端通过 `diagnostics_startup_failure_get` command 拉取失败快照，不新增事件流。

## 2. 宿主 → 前端

### 2.0a `file_transfer_progress`

- **来源**：`src-tauri/src/commands/file_manager/fs_transfer.rs`
- **监听方**：多项目联调文件区传输进度卡
- **作用域**：广播；前端按 `transfer_id` 过滤
- **payload**：

```ts
type FileTransferProgress = {
  transfer_id: string;
  phase: "scanning" | "transferring" | "completed";
  total_bytes: number;
  transferred_bytes: number;
  total_files: number;
  transferred_files: number;
  current_path: string | null;
};
```

目录传输先发 `scanning`，统计完成后按固定大小缓冲区流式复制并节流发送
`transferring`，最后发送一次 `completed`。错误由命令返回，前端保留最近一次
进度并转失败态。

### 2.0b `cloud_open_progress`

- **来源**：`src-tauri/src/commands/file_manager/cloud_open/mod.rs`（`cloud_open_cached`）；
  `src-tauri/src/commands/file_manager/cloud_drive/command.rs`（`cloud_drive_download`，「下载 / 另存为」
  复用同一事件与 payload，取消也复用 `cloud_open_cancel`，不另加事件）
- **监听方**：`src/features/open-with/cloudOpenStore.ts`（云盘下载后打开的进度条）。`cloud_drive_download`
  目前前端只看命令结果、不展示进度条（见 `src/features/knowledge-base/cloud-link/downloadCloudFile.ts`）
- **作用域**：广播；前端按 `requestId` 过滤
- **payload**：

```ts
type CloudOpenProgress = {
  requestId: string;
  receivedBytes: number;
  totalBytes: number;
};
```

开始下载时发一次 0，下载中按 120ms 节流发送，写完后再发一次最终字节数。
缓存命中（版本未变）时不下载，也不发进度。取消与失败由命令返回
（CLOUD_OPEN_CANCELLED / CLOUD_OPEN_FAILED / CLOUD_OPEN_TOO_LARGE；`cloud_drive_download` 为
CLOUD_DRIVE_*，见 `docs/error-codes.md` §12.2）。网关 `/secure/cloud-drive/download`（Agent 的
`drive_download`）不发此事件。

### 2.0 `skills_registry_changed`

- **来源**：`src-tauri/src/security/skill_install/`
- **发送方式**：Host 在 install commit、uninstall 或 rescan 完成
  `Sidecar reload → SQLite` 严格同步后广播。Skill 合集另有三种 `reason`：`install_batch`
  （批量提交）、`bundle_enabled`（整组启停，`synced_count` 为成员数）、`bundle_uninstall`（整组卸载）；手动合集（Q403）的新建 / 并入 / 改名 / 移出 / 解散只改分组、不 reload，
  广播 `bundle_updated`（`synced_count` 为操作后合集成员数，解散时为原成员数）。
- **监听方**：能力中心 `useSkillRegistryRefresh`。
- **payload**：

```ts
type SkillsRegistryChangedPayload = {
  reason: string;
  synced_count: number;
};
```

该事件只表示 SQLite 注册表已经提交，可以安全重读。Sidecar watcher 不得直接通知
UI；UI 不得把该事件当增量数据拼接，而应重新执行列表查询。

### 2.0.1 `skill_install_progress`

- **来源**：`src-tauri/src/security/skill_install/progress.rs`（`ProgressReporter`）；常量
  `ipc/constants/skill_install_events.rs::SKILL_INSTALL_PROGRESS`，出口由
  `state/skill_install_init.rs` 经 `install_progress_sink` 注入（Q-75）
- **发送方式**：`app.emit("skill_install_progress", payload)`，广播；Skill 安装预览（下载、解包、
  复制并算哈希）与提交前复核（重算来源哈希）期间发送；Q-81 起 Skill 市场安装与 skills.sh 第三方
  安装的下载阶段经共享的 `response_to_file` 也发 `downloading`（payload 不变）
- **监听方**：`src/features/skill-install/useSkillInstallProgress.ts` → `SkillInstallProgress`
  （显示「正在校验 N/总数」，文件较多时提示可能需要几分钟）
- **payload**（Rust `SkillInstallProgressPayload` 未进 specta 导出，前端在
  `src/platform/abilityEvents.ts` 按本契约手写）：

```ts
type SkillInstallProgressPayload = {
  phase: "downloading" | "extracting" | "verifying";
  processed: number; // downloading 为字节数，其余为条目 / 文件数
  total: number; // downloading 时 0 表示服务器没给长度
};
```

节流：每 200 个文件（下载阶段每 4 MiB）或距上次 250 ms 二者先到者发一次，阶段结束补发最终值
（`PROGRESS_EMIT_EVERY_FILES` / `PROGRESS_EMIT_EVERY_BYTES` / `PROGRESS_EMIT_INTERVAL_MS`）。
事件不带请求 id：同一时刻只有一个安装面板在预览或提交，前端只在进度条挂载期间监听、取最新值；
进度只是附加信息，成败以命令结果为准。

### 2.1 `agent_stream`

- **来源**：宿主 `src-tauri/src/commands/agent/mod.rs`
- **发送方式**：`app_handle.emit("agent_stream", payload)`
- **作用域**：广播到所有窗口
- **典型监听方**：前端对话流渲染逻辑（当前见 `src/stores/chatStore.ts`）
- **触发时机**：
  - 宿主从 sidecar SSE 读取到一条 `data: {...}` 事件时，注入当前 `stream_id` 与 `stream_thread_id` 后转发（宿主值覆盖 sidecar 同名字段）；
  - 用户中止流式对话时，宿主补发 `{ type: "done", reason: "aborted", stream_id, stream_thread_id }`；
  - 流异常结束但未收到终止帧时，宿主兜底补发 `{ type: "error", code: "UPSTREAM_DISCONNECT", stream_id, stream_thread_id }`。
- **线程守卫**：`stream_thread_id` 是宿主专用字段（Rust `sse::STREAM_THREAD_ID_FIELD` / 前端
  `SSE_STREAM_THREAD_ID_FIELD`），不同于 sidecar 自带的 `thread_id`（可能是子线程）。前端监听者在
  `stream_id` 过滤后再核对它：缺失放行，不一致丢帧并 `[stream:guard]` 告警（`src/platform/streamFrameGuard.ts`）。

**当前 payload 事实**：

```ts
type AgentStreamEvent = {
  type?: string;
  stream_id?: string;
  stream_thread_id?: string;
  [key: string]: unknown;
};
```

**受控例外**：

`agent_stream` 是当前唯一未纳入 Rust → specta 生成链的宿主事件 payload。
原因：sidecar SSE 透传宽 payload（`serde_json::Value`），宿主只补充 `stream_id`
作为同一窗口连续流的归属字段；前端以 `stream_id` + `type === "done"` /
`type === "error"` 作为稳定契约，其余字段以 sidecar 输出为准。
严格结构化登记为后续 agent 域专项切片债务，不在当前类型生成链范围内。

- 前端当前明确依赖的终止态：`{ type: "done", stream_id }` / `{ type: "done", reason: "aborted", stream_id }` 和 `{ type: "error", stream_id, ... }`
- 其余字段以 sidecar SSE 实际输出为准。

#### 2.1.1 SSE `type` 值真源（与 `app/api/agent/sse.py::SSE` 双向同步）

sidecar `app/api/agent/sse.py::SSE` 与本文档下面这张表**双向**对齐——
`scripts/check-structure.ts::checkSseEventsConsistency` 会扫两侧，
任何一边新增 / 删除 / 改值不同步都会让 `npm run check:structure` hard fail。
新增事件请同时改两处。

`agent_stream` 当前透传的 SSE `type` 值集合：

- **plan 流转**：`plan_start` / `plan_done` / `todo_delta` /
  `await_user_confirm` / `plan_execute_started`（卡内修改与方案状态见 §2.1.3）
- **图执行节点**：`status` / `node_start` / `node_end`
- **模型 token / 思考 / 工具增量**：`thinking` / `token` / `tool_delta`
  隐藏工具（ask_user / artifact_report / 任务 builder 专属工具）的 `tool_delta` 只发首帧：
  带 name / call_id / index、args 置空、`hidden: true`，其后的参数增量不发，参数由 `tool_start` 补齐。
  首帧让前端按模型发出的顺序建 tool_call 段（段带 hidden，不渲染），并行批次里隐藏工具
  不再因为晚建段而排到后面，回放的 tool_calls 顺序与运行态一致。旧前端会照常建一个空参数段，
  随后被 `tool_start` 覆盖，且该段没有 hidden 标记时会短暂画出卡片（新前端无此问题）。
- **结构化思考块**：`thinking_blocks`——模型在一次迭代结束时回传的完整思考块，
  payload 为 blocks（原样透传的块数组）+ model_iteration_id。**不渲染**，
  存在的唯一理由是落库：运行态那轮它挂在内存 `AIMessage.additional_kwargs` 上随
  请求原样回发，而下一轮历史由前端持久化段落重建，没存过它就凭空消失，
  history_prefix_fingerprint 随之变化触发 epoch 轮转，整段 prompt cache 作废重
  建（实测跨轮 miss 上游成本约 5 倍）。前端存成 `thinking_blocks` segment，
  `historyBuilder` 按 model_iteration_id 回挂给同一次迭代的 ai 消息。插件绑定
  时该帧不进 plugin_guard 缓冲（它不是用户可见正文），也不会把缓冲里待门控的最
  终答案顶出去。旧前端查表 miss 可安全忽略。
- **正文撤回**：`token_retract`——payload 仅 model_iteration_id。`token` /
  `thinking` 帧都带 model_iteration_id；插件绑定轮次里本轮发起过
  plugin_workspace(invoke_action) 后，最终答案可能被 plugin_guard 驳回（模型重跑）
  或替换成"未完成"文案。请求带 retractable_text=true（桌面会话，宿主组装 sidecar
  请求时置位）时正文照常流式，被驳回时先发本帧再继续；前端 retractIterationText
  删掉该迭代的正文段与思考段（第一段清空留作占位）。不带该字段的消费方（渠道
  headless）仍缓冲到裁决之后，永远收不到本帧。
  本轮没发起过插件写动作时门必然放行，两类消费方都直接流式。
  追加（0.4.5）：可选字段 scope。缺省即上述正文撤回；`scope="attempt"`（常量
  `stream_event_policy.TOKEN_RETRACT_SCOPE_ATTEMPT` / 前端 `streamSegments.TOKEN_RETRACT_SCOPE_ATTEMPT`）
  表示该迭代这次模型调用整体作废（目前只有 DAB `UPSTREAM_TOOL_CALL_INVALID`，见
  `llm_retry_codes.RETRACT_ATTEMPT_DAB_CODES`）。发射点：`llm_retry.ainvoke_with_retry` 每次拿到这类码都先派发
  内部自定义事件 llm_attempt_retract（payload 仅 code；`llm_attempt_policy.emit_attempt_retract`），
  stream_routes 在 agent 节点、请求带 retractable_text 时把它翻成本帧（带当前 model_iteration_id），
  顺序总在随后的 `llm_retry` 或 `error` 终止帧之前。前端 `retractIterationAttempt` 删掉本轮该迭代的
  正文 / 思考 / 思考块 / 工具调用段（第一段正文留作空占位），并清掉这些调用的本地累计
  状态；工具结果、审批段与用户气泡不动。旧前端不认 scope 时退化为正文撤回，安全。
  llm_attempt_retract 是内部事件，不在 passthrough 白名单里，对外只有本帧。
- **工具调用**：`tool_start` / `tool_result` / `file_output`
  被拦下、没有真正执行的调用（项目指令预检、子代理数量门禁、Chat 守门、用户拒绝、
  无人值守拦截等）没有 `tool_start`，只有一帧 `tool_result`，output 与写进模型历史的
  工具结果原文一致；它由 tool_node 派发内部事件 unexecuted_tool_result，流层转成本帧。
  这类回执由系统写出（含真正的 `<refreshed_project_instructions>` 块），流层只剥 NUL 与截断，
  不再做规则标签转义；执行过的结果在 tool_execution 与流层各转义一次（幂等），两边一致。
  来源（0.4.6 起是 sidecar 事件总线，全表见 §2.1.6）：执行完成的调用来自总线 tool_end；工具抛异常时只有
  tool_error、没有 tool_end，流层用 tool_error_text 拼出与写进 ToolMessage 相同的失败回执，照样发一帧
  `tool_result`（同样带 call_id / event_id，不带 executed）。少了这一路，失败原因不会落库，历史前缀也会漂移。
  经 call_deferred_tool 调用的工具，`tool_start` / `tool_result` 的 tool 与 input 是
  真实工具，`tool_start` 另带 `deferred: true`；落库的 tool_call 段保留外层调用
  （call_deferred_tool + `{name, arguments}`），桌面端没收到流式入参时与宿主 headless
  一样据此还原。
  sidecar 执行前改写过的调用（延迟调用解包、input 包装展开、旧工具名换新协议）在 `tool_start`
  上另带 wire_name / wire_args（字段名不加反引号，理由同 usage 条）：模型原样发出的工具名与参数
  （json.dumps，插件工具与 input 同样先脱敏）；未改写过时不带。桌面端没收到流式入参时把它们存进
  tool_call 段的 metadata.wireName / wireArgs，卡片仍按 tool / input 展示；重建历史时调用带参数原串
  wire_args、args 置空，sidecar 优先解析原串（解析不出对象或没有原串时退回 args）。
  宿主 headless 暂不读这两个字段，仍按 deferred 还原外层调用。
  插件工具（plugin_workspace / plugin_worker）的结果在运行时 ToolMessage 与 `tool_result` 里用同一个
  plugin_redaction.sanitize_tool_output 脱敏，只遮凭据、不遮邮箱，两边逐字节一致；执行参数不脱敏，
  input / wire_args 脱敏真改动了参数的那一轮落库与轮内不同（前缀漂移一次）。
  `tool_result` 单条超过单条上限（50k 字）时另带可选 model_content：模型看到的单条截断版，前端存进结果段
  `metadata.modelContent`，后续 `tool_result_reminder` 带的 model_content（含本批预算裁剪）覆盖它。
  terminal 工具的 `tool_result` 在工具原始输出最后一个非空行是 `[shell_end …]` 时另带可选 shell_outcome（本段的
  工具名、模块名、状态值与字段名不加反引号，理由同 usage 条）：该行的结构化版本，与宿主 outcome 同形（snake_case，
  键名见 codegen `SHELL_END_LINE`，字段名 `SHELL_END_LINE.FRAME_FIELD`）。只认 sidecar 追加的末行，命令输出里自带的
  同形文字不算；三个出口（执行完成、抛异常、未执行）统一由 tool_result_frame 组帧。前端存进结果段 `metadata.shellOutcome`，
  卡片优先读它、没有时（老 sidecar、老会话）再解析文本行。output 不变，宿主 headless 不读它。
  上面那类未执行的 `tool_result`（只由 unexecuted_tool_result 转来）另带 executed: false（字段名不加反引号，
  理由同 usage 条；字段名真源 `src-tauri/src/ipc/constants/tool_result_frame.rs`，经 codegen:ipc 生成
  `TOOL_RESULT_FRAME.EXECUTED_FIELD`（Python `TOOL_RESULT_FRAME_EXECUTED_FIELD`））；
  执行过的结果（含抛异常的）不带，帧与以前逐字节一致。前端存进结果段 `metadata.executed`，渲染项带
  executed: false，`getToolStatus` 先于一切输出判定返回 not_executed：卡片沿用失败样式（bad 色、X 图标、
  展开原因），标签文案是 `tool.status.notExecuted`（「未执行」）；正文仍走 displayToolOutput，原因文案不变。
  回放读落库 metadata，与轮内一致；老会话没有该键，状态照旧按输出判定。
- **最终产物**：`file_output` 仅在 artifact_report 工具已经由 Host
  `/secure/agent-output/record` 成功写入 `user.db.output` 后发送。payload 为
  `{ id, idempotency_key, thread_id, turn_id, stream_id?, tool_call_id?,
  file_name, stored_path, file_size, mime_type, title, description, source,
  primary, created_at }`；前端只更新聊天卡片与最终产物列表缓存，不再反向调用写
  IPC。旧前端可忽略新增字段，既有卡片字段保持兼容。
- **技能使用统计**：`skills_used`——`done` 之前 emit 一次，携带 names
  （本轮 `#chip` 显式技能 ∪ `skill(load)` 加载的技能名去重列表）。消费点：
  前端 `streamHandlers/streamMisc.ts::handleSkillsUsed`，对每个技能调用
  skill_db_record_usage 累加 use_count，再广播 `SKILLS_CHANGED` 刷新
  技能管理页读数。used_skill_names 为空时不发本帧；旧前端查表 miss 可安全忽略。
- **Skill 渐进运行时**：`skill_runtime_state`——请求携带的 runtime 经 Sidecar
  注册表重新校验后、以及 `skill(load/read_section)` 成功更新后发出。payload 为
  `items: [{ skill_name, fingerprint, loaded_section_ids, last_used_at }]`，不含
  Skill 正文或绝对路径。前端把最新状态写入当前 assistant segment metadata；
  下一轮按 segment 顺序提取并作为可选请求字段回传。旧客户端忽略该帧，旧会话
  缺 metadata 时回落空状态。
- **子 worker**：`worker_spawned` / `worker_done`——发射点：子代理 `app/tools/delegate_run.py`
  （SubagentRun.emit_spawned、交付与失败收尾；后台子代理在本轮结束后改由
  `delegate_background_launch.route_event` 收进后台缓冲）、团队成员 `app/agent/team/member_run.py`（launch.emit）；
  流层 `stream_custom_frames.custom_event_frame` 原样翻译。
- **子代理过程实时外发（subagent 独立窗口）**：`worker_thinking` /
  `worker_token` / `worker_tool_start` / `worker_tool_result` /
  `worker_compact_started` / `worker_compact_done` / `worker_compact_failed` /
  `worker_cache_epoch` / `worker_usage` / `worker_todo_update` / `worker_llm_retry` /
  `worker_recoverable_model_failure` / `worker_model_failover` / `worker_network_wait` /
  `worker_network_restored`——子代理执行
  过程的实时流。发射点：`app/tools/delegate_stream.py::consume_subagent_events`
  （经 `eventbus.graph_run.open_graph_run` 驱动子图、读子图总线上的事件，翻成 worker_* 自定义事件后经
  `eventbus.dispatch` 发到父流出口 → stream_routes 翻译）；消费点：前端 `streamHandlers/streamSubagent.ts`
  （按 worker_id 路由写入对应隐藏子线程 `subagent-{worker_id}`，驱动右侧
  sub_agent 标签页实时渲染）。payload（worker_id 全部**必填**）：
  `worker_thinking` / `worker_token` 携带 content（思考/正文增量，与主
  agent 同名帧同口径，同等经 redaction 通道）；`worker_tool_start` 携带
  tool / call_id / input（JSON 序列化）；`worker_tool_result` 携带 tool /
  call_id / output（超长按主流同口径截断），由 unexecuted_tool_result 转来的结果另带 executed: false
  （字段名同上 `TOOL_RESULT_FRAME.EXECUTED_FIELD`），前端存进子线程结果段 `metadata.executed`，子代理面板卡片同样显示
  「未执行」，执行过的不带；`worker_todo_update` 携带 todos（与 `todo_update` 同形），
  是子代理自己 todo_write 的清单——子树里的 `todo_update` 由 stream_event_policy 改名成它，
  前端只挂到对应 worker（卡片摘要 + 子任务标签页完整清单），不改父对话进度。状态机：`worker_spawned`（任务
  下发，含 task 全文）→ worker_* 过程帧（0..n）→ `worker_done`（success +
  answer 终稿；失败带 error_type）。`subagent-` threadId 前缀是 sidecar
  （子图运行的 thread_id，`delegate.SUBAGENT_THREAD_PREFIX`）与
  前端隐藏子线程 id 的跨进程对齐凭据。旧前端查表 miss 可安全忽略（向后
  兼容）；`worker_spawned` / `worker_done` 既有 payload 字段含义不变
  （worker_done 新增可选 error_type；团队成员向负责人提问时带可选
  asks_lead=true，此时 answer 是问题原文；worker_spawned 新增 context_fork，
  为 true 表示这次是带记忆运行（`inherit_context=true`，继承主对话完整上下文），
  researcher / operator 都可能为 true，见 `docs/mode/上下文Fork设计.md` §五；
  worker_spawned 新增 isolated / worktree_branch，isolated=true 表示 operator 在隔离 git
  工作树里运行，worktree_branch 是它的分支名；worker_done 新增可选 worktree，
  为工作树收尾结果 {branch, base, commits, changed, diff_stat?, merge_hint?, note?}，
  收尾失败时是 {error:{code,message}}，见 `docs/mode/上下文Fork设计.md` §六；
  worker_done 新增可选 report，为文档交付（researcher）的报告卡片
  {path, title, bytes}，此时 answer 是报告摘要而非全文，
  见 `docs/mode/子代理状态与组合方案.md` §2.1 / §6 阶段 1；
  worker_spawned 新增 steerable / dialog / interactive（这一轮可插话 / 交付后主 Agent 可追问 /
  用户可在标签页里续聊）与 source（main 或 user；user 表示用户在子代理标签页里续聊的一轮，
  前端只接进子线程、不在主对话长卡片），见同文档 §2.2–§2.5；
  worker_spawned 新增可选 branch，为可写子代理在沙箱里工作的分支名（run 传的 branch，没传时为自动建的
  task-<摘要>；直写主工作区与只读子代理为 null），前端 WorkerGroupCard 据此显示分支名与「查看差异 / 合进集成分支 /
  丢弃」，见同文档 §2.4.2。分支列表变化不另发事件：前端在 subagent_tool 的 tool_result、worker_done 到达、
  回答结束与卡片操作后经宿主命令 subagent_branch_list 重新拉取）。
- **子代理阶段**：`worker_state`——isolated operator 在沙箱池里排队/拿到槽位时外发。
  发射点：`app/tools/delegate_run.py::_emit_state`（经 `delegate_worktree.take_queued_slot`）；
  消费点：前端 `streamHandlers/streamWorkers.ts::handleWorkerState`（主流与后台子代理事件同处理）。
  payload：worker_id（必填）、phase（取值 queued 或 running）；phase=queued 时带 position（排队位置，
  从 1 起）/ busy / held / pool_size；phase=running 时带 worktree_branch。卡片在 queued 时显示
  “排队中 · 第 N 位”且可中止；收到 running 或 worker_done 即离开排队态。旧前端忽略该帧
  （向后兼容），见 `docs/mode/子代理状态与组合方案.md` §2.4.1。
  5e 起 isolated operator 先发 worker_spawned 再取槽（发射点 `app/tools/delegate_sandbox_open.py`）：
  phase 另可取 snapshotting（非 git 项目正在做影子仓库快照，前端显示“准备中”），随后才是 queued / running；
  沙箱准备失败时直接以 worker_done（success=false，error_type=SandboxPrepareFailed）结束卡片。
  #26 起派发排队也走 phase=queued（发射点 `app/tools/delegate_queue.py`）：同一对话 direct 名额被占、
  或后台名额满时，payload 带 position 与 waiting_for（取 direct_operator / background_slot，真源 `SUBAGENT_WAITING_FOR_DIRECT` / `SUBAGENT_WAITING_FOR_BACKGROUND`，见 `app/tools/delegate_constants.py`），不带 busy / held；
  轮到了外发 running。排队被中止、派发那一轮被中断或等待超时，以 worker_done（success=false，
  error_type=SubagentCancelled / SubagentQueueTimeout）结束卡片。
  子代理对话（同文档 §2.2–§2.5）也走这一帧，发射点还有 `app/agent/subagent_runtime/inbox.py`、`ask.py`、
  `lifecycle.py`，消费点还有 `streamHandlers/streamSubagentDialog.ts`：phase 另可取 waiting（带 question
  {question_id, question, options}，子代理用 ask_main 在等主 Agent 回答）与 idle（本轮已交付、实例保留可续聊，
  带 dialog / interactive）；任一 phase 下可带 steer {text, source, late_answer, steer_id}（收件箱收到一条插话，
  前端写成子线程里「运行中补充」的用户段，按 steer_id 去重，后台回放不会重复写入）或 answer {question_id, text, timed_out}（提问已结束）。
- **后台子代理**：subagent_tool 默认后台运行（wait=false），派出它的那一轮还开着时
  上述 worker_* 帧与子代理内的 `tool_permission_request` 照常走当前流；那一轮
  结束后不再有流可走，sidecar 把同样 payload 的帧（多一个 bg_seq 序号）缓存在
  app/tools/delegate_background.py，前端 features/background-subagents 经
  agent_workers_poll（POST /workers/poll，按游标长轮询）拉取后用同一组处理函数接回原卡片
  与子线程。做完的结论只送达一次：主 agent 还在某一轮里时由 background_inbox 节点在它
  下一步前注入；没有轮次在跑时前端（或渠道回路）agent_workers_claim（POST /workers/claim）
  认领并以返回的 content 唤醒新一轮。唤醒轮是系统消息：请求带 system_origin=subagent_results，
  sidecar 把正文写进 foot 的同名键、不产生 body；前端用户段记 metadata.systemOrigin（正文仍以
  「【后台子代理结论送达】」开头，界面画成系统提示）。认领是 120s 租约：用户段落盘后
  agent_workers_settle（POST /workers/settle，delivered=true）确认；对话忙或发不出去时
  delivered=false 释放；超时未确认的结论自动回到待送达，不会丢。
  kind 值经 codegen 生成（`WORKER_KIND` / `WORKER_KIND_*`）。sleep 工具的定时唤醒（kind=sleep，0.4.5）同样走这套通道：
  title 是原因、shell_id 是唤醒时刻（epoch 毫秒），提示条显示「将在 HH:MM 唤醒：原因」，✕ 与对话删除都经 agent_cancel_subagent 撤回；
  它不计入 runtime_snapshot 的 subagents 数。轮后完成的后台压缩（kind=compaction）也走这套通道但不唤醒新一轮：
  poll 快照另计 compactions 字段（不计入 undelivered），前端用 agent_workers_claim(kind="compaction") 认领，
  results[].payload 是与 `compact_applied` 同形的摘要载荷（content 为空），校验不过时 agent_workers_settle(discard=true) 作废。
  poll 快照另带 `live: {stream_active, workers}`（2026-10-29，V2-9）：本进程里该对话的主流是否还登记着、
  哪些子图还在跑（delegate_cancel 运行表）。宿主或 sidecar 重启后库里还停在 running 的子代理卡片
  没人再发 worker_done：前端在历史载入完成与流结束时（`orphanWorkers.ts`），以及停止返回 not_running 时，
  对 `stream_active=false` 且不在 `live.workers`、running 里的卡片完整水合后收尾为已中止并落库；
  快照里没有 live 字段（旧版 sidecar）时不收尾。
- **HITL（人类参与）**：`tool_permission_request` / `todo_update` /
  `ask_user_question`。Task Builder 的 shell 审批额外携带可选
  approval_mode（auto / once / always）；once 允许当前隐藏 thread 记忆放行，
  always 由 sidecar 强制忽略 session-wide 放行。只有请求显式带了 task_builder_shell_policy
  （任务画布副驾）才有这个字段；对话页「任务」档不带档位，shell 卡与普通对话一样
  受安全确认开关管、可被本轮放行（2026-11-11 修复）。只有 always 无视开关逐条确认，
  once 跟随开关。浏览器登录态共享开关的确认卡也携带 `approval_scope="single_call"`。长期记忆写入额外携带
  `approval_scope="single_call"`；前端只展示单次允许/拒绝，Sidecar 同时拒绝
  category/turn 记账。展示 payload 仅含 action、scope、entry ID、tags、字符数与
  截断脱敏摘要，不含完整记忆正文。长期记忆卡另可携带（Q-286，`memory_proposal_groups.py`）：
  group_id（mg- 加 12 位十六进制）/ group_size / group_leader（帧顶层）——多个对话同时提出**完全相同**
  的同一条记忆时合成一组，作答任一张全组生效，只有领头成员开待决面板镜像卡、弹桌面通知；tool_input
  里另可有 similar_to `{id, revision, kind, title, match, similarity}`（与已有条目相近，照写，卡上提示核对）
  与 context_unavailable=true（额度或查重暂时读不到）。合卡键在卡片私有字段 _memory_group 里，下发前取走。
  组人数变化或领头离开（超时、流中断）时，各成员在自己的流里发 `tool_permission_group`
  `{approval_id, group_id, group_size, group_leader}`，前端据此更新人数提示；组内成员结算时发
  `tool_permission_settled` `{approval_id, group_id, outcome}`（outcome 取 approved / rejected / timeout），
  前端把这张卡收起为已处理（作答发生在别的对话里）。不合卡的卡不发这两个事件。子代理与 Team 成员
  的这两帧与确认卡同路径外发并附 worker 字段。本段只列事件名加反引号，字段名不加（§2.1.1 真源校验）。作答
  `POST /tool-approval` 时卡已不在等待，返回 `{success: false, code: "APPROVAL_NOT_PENDING",
  reason: "timeout" | "stream_ended" | "unknown"}`。规则提案复用该事件并携带
  `kind="rule_proposal_approval"`、`approval_mode="once"` 与
  `approval_scope="single_call"`；展示 payload 是 Host 生成的 proposal ID、目标
  `AGENTS.md`、before/after hash、tracked 标志、有效期及 unified diff。前端对该 kind
  只渲染「允许本次 / 拒绝」，不得提供 category、turn、session-wide，也不得转入
  file_edit Keep/Undo。所有确认事件的 timeout_seconds 来自统一
  `AGENT_APPROVAL_TIMEOUT_SECONDS`（60–360，默认 120），可在设置页的
  「Agent 执行安全确认」下配置；前端只用它显示倒计时，
  归零后不得提交 `approved=false`，最终 rejected 或 timeout 由 Sidecar 等待结果
  判定，避免把超时伪装成用户拒绝。`ask_user_question` 的每个 question 可携带
  `input_kind="credential"` + `domain=<站点主机名>`（顶层同名字段镜像首题）：前端渲染账号密码卡，
  密码经 `browser_credential_upsert(owner="agent")` 直写本机保管箱，回传 answer 只含
  `selected=["credential_saved"|"credential_declined"]` 与 `free_text=<用户名>`，
  sidecar 拒收其它形态的 free_text，密码永不进入 SSE / 模型上下文。
  子树提问（2026-11，fix-subagent-ask-user-card）：子代理（同步 / 后台）和 Team 成员调用 ask_user 发出的
  `ask_user_question` 不再被子树默认拒绝，统一显示在**父对话**。同步子代理与 Team 成员的事件冒泡进父流，
  由 `stream_event_policy.subtree_custom_frame` 放行；后台子代理经 subtree_forwarder 转发（父轮流仍在时
  直推父流，否则进 bg 缓冲，由前端 poller 取回）。payload 在原有字段上追加
  source_worker_id / source_name / source_kind（取值 subagent | team_member，label 以 `team:` 开头即成员）
  以及 WORKER_SCOPED 的 worker_id / instance_thread_id / role；前端据此在卡片上方标注「来自子代理/成员 xxx」。
  （本段的转发器名、字段名、取值与命令名不加反引号，理由同 usage 条：§2.1.1 的反引号 token 会被当成 SSE type 校验。）
  回答链路不变：宿主命令 agent_submit_question_answer → `/api/v1/agent/answer-question` 按 question_id 唤醒发问子代理。
  超时语义不变：子代理侧照常超时返回；该 worker 的 `worker_done` 到达（流内或 poll）时，前端把**来源为该
  worker** 的未答提问卡标记为过期；超时后、worker_done 前提交会得到 success:false，同样标记过期。
  其它子树自定义事件仍默认拒绝。
  同事转发确认卡（shares S1，2026-11）：工具 share_with_colleague 复用本事件，单题，input_kind=share_confirm，
  options 为空；题目上多一个 share 对象（字段名常量在 python/app/agent/share_context/constants.py）：
  recipients（模型给的同事名字原文，已去空白去重，1～20 个，卡片按名字匹配同事让用户确认）、
  content_scope（last_turn / selected / summary / message）、note（≤500 字或 null；message 时必填）、via=agent_card、origin=agent、
  reply_mode=group（契约 §0 第 12 条的默认值，用户在卡上可改 private，工具不接这个参数）、thread_id、
  source（thread_id + scope；last_turn 时另带 before_turn_id = 当前助手轮 id，表示「该轮之前最近一轮完整问答」，
  由卡片解析成具体消息；selected 由用户在卡上勾选，summary 由卡片调 /api/v1/share/summary 生成；
  message「只发一句话」不带对话内容，卡片用 note 预填一个文本框，发送 kind=message、一条 role=user 的消息）。
  卡片在用户点发送后经宿主 colleague_share_create 真正发送，sidecar 不发任何网络请求；回答只接受
  selected=["share_sent"|"share_cancelled"]，free_text 可放回执摘要（如 share_uuid，截到 500 字）回给模型。
  进待确定表镜像（card_kind=share，标题「转发给同事」，摘要 = 收件人 · 范围标签，不带正文和留言）。
  无人值守 / 远程渠道 / 任务画布时工具直接返回 SHARE_AGENT_NEEDS_CONFIRMATION，不发本事件。
  插件接入卡（Q314 B 方案，2026-11）：plugin_worker 带 plugin_id 且目标插件未接入本对话时复用本事件，
  单题，input_kind=plugin_activation，options 为空；题目上多 plugin_id / plugin_name / grant_required / thread_id 四个字段。
  卡片「接入」先经宿主命令 plugin_thread_activate 重复校验（可否接入、本电脑授权、手机放宽档），
  通过后前端写入 activatedByThread，从下一条消息开始生效，本轮不补发绑定、不重试调用；回答只接受
  selected=["plugin_activated"|"plugin_declined"|"plugin_grant_opened"]。grant_required=true 时主按钮是
  「去设置授权」，只回 plugin_grant_opened，不接入。无人值守与渠道（channel- 前缀）对话不弹卡，IM 保留 !p；
  超时分类沿用 ask_user（CARD_CATEGORY_ASK_USER）。不进待确定表镜像。
  处理同事任务确认卡（同事三线 ②，2026-11）：issue 工具 accept / decline / approve / return 复用本事件，
  单题，input_kind=task_action_confirm，options 为空；题目上多一个 task_action 对象（字段名常量在
  python/app/tools/issue_inbox_constants.py 的 CARD_* / PREVIEW_*）：action、thread_id、preview
  （宿主给的 title / from / due_at 原文，只给本人看）；accept / decline 另带 item_key（`<来源>:<原始 id>`）、
  source，accept 再带 to_thread（this / new / self）、exec_preview（{silent, reason}，宿主现算，卡上只读）、
  would_accept（observe 模式下「自动模式下会接收」标签，取宿主条目的 `wouldAccept`）；approve / return 另带 issue_id、review_via
  （colleague / thread）；decline / return 带 reason，approve 可带 comment。验收留言（用户 11-19 定）：卡上完整
  显示要发出的原文，本人可改可清空（return 的 reason 不能清空），超限先截断并提示；review_via=colleague 时
  return 的 reason 随「退回」发出（≤500），approve 的 comment 在「通过」成功后经 colleague_share_reply 作为一条回复
  发到这条派任务（≤4000）；review_via=thread 时作为本人验收意见（≤1000）。
  出卡前宿主 /secure/issue/inbox 已校验条目还在等本人；sidecar 不发任何写请求。用户点确认后前端
  （src/features/issues/agent-task-action/taskActionRun.ts）按待办页同一套函数执行；回答只接受
  selected=["task_action_done"|"task_action_cancelled"|"task_action_failed"]，failed 时 free_text 开头是
  错误码（`CODE: 说明`，码见 error-codes.md §52）。done 时 free_text 首行是动作摘要；验收时其后
  可有 `message_failed: CODE`（通过已成功、留言没发出）与 `message: 实际发出的原文`（到末尾），结局行也据此显示。进待确定表镜像（card_kind 同转发卡，标题「处理同事任务」，
  done / failed → approved，cancelled → rejected）。手机端只能拒绝（映射成 task_action_cancelled）。
  无人值守 / 远程渠道 / 任务画布时工具直接返回 ISSUE_ACTION_NEEDS_CONFIRMATION，不发本事件。
- **Task Builder 画布 RPC**：`task_graph_op`——仅 Task Builder 隐藏流发出，
  payload 为 operation_id / operation / arguments；前端完成图校验、变更或
  测试运行后，经 agent_submit_task_graph_operation_result 回传 success /
  result_json / error。事件名由 codegen_ipc 的 AGENT_SSE_EVENT 生成；
  operation_id 单次消费，超时或重复应答返回未找到。
  Builder 会话按 taskbuilder-{taskId} 保存为隐藏 thread，并通过标准 segments
  恢复；请求携带 history、独立 model_key / reasoning_effort /
  enable_thinking 与 task_builder_shell_policy（画布总是显式下发；缺省时宿主不再补 always，
  原样省略，sidecar 按「未设置」处理）。
- **Harness（Agent Complex 档）编排**：所有 payload 带 schema_version；
  `harness_plan`（start 节点产出，携带 plan：plan_id / title / goal / summary /
  constraints / success_criteria / todos；todo 可带 acceptance_criteria /
  expected_artifacts / verification，并带 durable revision）/
  `harness_checkpoint`（后端权威快照的非敏感 UI 投影，携带 plan_id / revision /
  lifecycle / resumable / current_todo_index / current_todo_id /
  current_todo_status / current_execution_todos / updated_at；不含 submission 或 evidence）/
  `executor_todo_update`（Executor 使用 todo_write 更新当前 Planner L1 下的
  细粒度 L2 清单，携带 plan_id / parent_todo_id / todos；todos 的
  id / content / activeForm / status 与 Agent Lite todo_update 对齐）/
  `todo_status`（显式提交和 review 验收推进，
  携带 plan_id / index / todo_id / status（in_progress、awaiting_review、
  revision_required、completed、completed_unverified）/ submission_id /
  review_attempt / verdict / reason / feedback / degraded_reason；旧 forced_pass
  仅在读取历史时迁移为 completed_unverified）/
  `harness_summary`（end 节点最终总结，携带 summary 文本和 terminal revision）。
  Lite 路径不发出上述 Harness 专属帧；旧前端查表 miss 可安全忽略（向后兼容）。
  辅助节点（start / review / end）的内部 LLM 输出是面向编排的结构化
  JSON，**绝不**以 thinking / token 帧透出（`stream_event_policy.HIDDEN_LLM_NODES`，
  stream_routes 按节点名屏蔽）——产物只经上述三类帧承载。
- `usage` 可带 role：harness_planner、agent/executor、
  harness_review、harness_summary、compact。前端主占用环只使用
  Executor；各角色 context/cumulative 独立展示，累计费用可求和但上下文
  百分比不可相加。
- **上下文用量**：`usage`——每轮 LLM 调用后 emit 一次，携带 provider 真实
  usage 归一出的 context_tokens / context_window / model_key / compacted /
  call_tokens（字段名不加反引号：§2.1.1 的反引号 token 会被
  check:structure 当作事件名校验），前端据此画输入框旁的用量环并累计消耗；
  非流式增量，前端查表 miss 可安全忽略。
- **Prompt cache 阶段**：`cache_epoch`——请求首轮及可缓存前缀结构真正
  变化后发出，携带 cache_epoch、boundary_reasons、persisted_before_llm 与
  只含 SHA-256/计数的 context_meta；不包含 system、工具描述或历史正文。
  persisted_before_llm=true 表示 Host 已在 DAB 请求前完成 CAS 持久化，前端只
  同步内存状态，不得再次计算 epoch。
- **历史压缩**：`compact`——autocompact 成功后 emit 一次，携带
  tokens_before / tokens_after / messages_compacted / summary_text /
  attachments_text / skill_runtime_state / cache_epoch，以及让下一轮重建出本轮所发历史的
  active_skills（压缩时已激活的技能名，排好序）/ reissue_head（压缩后补发的那条 head 全文）/
  reissue_definition_state（它的 definitionState，`reset: true` 表示从周期基线重新起算；不走分段管线时
  后两项缺省）。summary_text 与 attachments_text 已转义分段标签，attachments_text 就是发给模型的那一条附件
  （技能与 Harness checkpoint 合成一条），模型侧不再收到 `[COMPACT_BOUNDARY]`。前端据此渲染仅含统计信息的
  压缩完成态卡片，并把摘要写成 summary segment 持久化（下轮以摘要为切点重建 history，补发的 head 放回压缩时
  已有的最后一条之后，摘要条目带 active_skills 交回 sidecar）。旧前端查表 miss 可安全忽略。
- **压缩生命周期（问题 2 可观测化）**：`compact_started` / `compact_failed`
  ——与 `compact`（成功）组成压缩任务卡片三态。发射点：
  同步压缩 `agent_node_support._maybe_compact`（自定义事件 compact_started / compact_failed）、硬线切点整理
  `agent_node_cut_compact.hard_line_cut_compact`（compact_started）；成功的 `compact` 由 `agent_node.agent_node`
  换入历史时派发（自定义事件 compact_done，带 compaction_id 时改发 compact_applied）→
  `stream_custom_frames.custom_event_frame` 翻译；消费点：前端 `streamHandlers/streamCompact.ts`。
  `compact_started` 携带 tokens_before / messages_before（压缩前消息条数）/
  context_window，前端插入「正在压缩上下文」进行中状态行（segType compact_status）；`compact_failed`
  携带 reason / tokens_before，进行中卡片转失败态并展示原因。状态机：
  started → compact（成功，过程段移除、由 summary segment 接棒）或
  started → failed（保守降级，历史不被低质量摘要替换）。触发阈值为窗口
  85%（`AUTOCOMPACT_TRIGGER_RATIO`，剩余 15% 触发）。`compact` 帧 payload
  为向后兼容的可选扩展；旧前端对新字段/帧查表 miss 可安全忽略。
- **非阻断后台压缩（P0）**：`compact_background_started` / `compact_applied` /
  `compact_discarded`——压缩作为后台任务运行，Agent 不停顿；任务就绪后在
  agent 节点入口（安全点）换入历史前缀，原样保留最近几轮。发射点：
  `agent_node_background_compact.background_compact_stage`（自定义事件 →
  `api/agent/compact_stream.background_compact_frame` 翻译，切点消息 id 转为
  cut_anchor 后去掉内部 cut_message_id）；消费点：前端
  `src/stores/streamHandlers/streamBackgroundCompact.ts`（handleCompactBackgroundStarted /
  handleCompactApplied / handleCompactDiscarded）。
  `compact_background_started` 携带 compaction_id / cut_anchor / tokens_before /
  context_window，在软线（窗口 × 后台比例）与硬线之间启动；
  `compact_applied` 携带与 `compact` 相同的字段外加 compaction_id / cut_anchor /
  messages_retained（换入后原样保留的尾部消息条数，摘要卡显示「保留最近 N 条消息」），
  表示后台结果已换入（cut_anchor 为 {seq} 或 {model_iteration_id}，标出原样保留的
  第一条消息，前端取其首个 segment，之前的 segment 被摘要覆盖）；`compact_discarded` 携带 compaction_id / reason，
  reason 取 CompactDiscardReason 枚举：prefix_changed / cut_missing / model_changed /
  window_changed / cancelled / failed / transient / anchor_unmapped /
  turn_ended（除 failed 外都不计入失败熔断；技能变化不再丢弃，附件换入时按当前 state 生成）。切点翻不成 cut_anchor 时 sidecar 作废任务，
  以 `compact_discarded(reason=anchor_unmapped)` 代替启动帧（请求未带 stream_id 时本轮模型迭代 id 跨轮会重名，
  这类切点一律按 anchor_unmapped 处理）；只有已发出启动帧的任务才可能换入。
  流在 done / error / 取消前把本条流锁点已确认的任务移交轮后送达（不发帧，经 /workers/* 的 kind=compaction），
  其余作废并补发 `compact_discarded(reason=turn_ended)`（流已关闭时只移交与清理登记表）。到硬线时先等在途任务，超时取消并回退同步 `compact_started`
  链路。手动压缩同样启动后台任务（发启动帧）后本轮立即结束、轮后送达；上一轮移交的任务未送达时不重复启动，
  启动不了（不适用 / 熔断 / 无切点 / 出错）时先取消在途任务再回退同步压缩。旧前端查表 miss 可安全忽略。
- **LLM 调用守护（问题 1B）**：`llm_retry`——LLM 调用遇瞬时错误（超时 /
  断连 / 网关 5xx）自动重试时，每次重试 emit 一帧。发射点：
  `app/agent/llm_retry.py::ainvoke_with_retry`（自定义事件 llm_retry →
  stream_routes 翻译）；消费点：前端 `streamHandlers/streamMisc.ts::handleLlmRetry`
  （渲染「调用超时，自动重试中 (n/N)」状态条目）。payload：source
  （agent / compact / harness）/ attempt / max_attempts / delay_seconds /
  error_type / message（截断 300 字符）。重试耗尽时不发本帧，原样抛出由
  `error` 终止帧兜底可见。旧前端查表 miss 可安全忽略。
  追加（0.4.5 Plan P1）：source 新增 "plan"（`RETRY_SOURCE_PLAN`）——Plan 模式的规划调用不在 LangGraph 内，
  custom event 送不出，由 `app/api/agent/plan_stream.py` 经 `ainvoke_with_retry(on_retry=…)`
  收集后直接产出本帧（位于 `status` 与 `plan_done` 之间），payload 同上；前端按主回答文案显示。
  追加（0.4.5）：部分 DAB 码有单独的重试上限（`llm_retry_codes.DAB_CODE_RETRY_CAPS`，目前
  `UPSTREAM_TOOL_CALL_INVALID` 只重试 1 次），此时 max_attempts 报该上限；这类码的重试帧前总有一帧
  `token_retract(scope=attempt)`（见上文正文撤回）。
- **压缩后主模型可恢复失败**：`recoverable_model_failure`——仅在
  `compact` 已成功、随后主模型尚未产生可提交输出或工具副作用、且瞬时错误重试
  耗尽时发出。payload：thread_id / model_key / source / compacted=true /
  error（type / message / retryable）/ recommended_actions /
  fallback_attempted / fallback_models / fallback_reason。前端持久化独立恢复 segment，绝不替换或
  删除 authoritative summary；恢复按钮通过 resume 请求复用最新 summary 切点
  重建 history，不追加伪造用户消息。本帧只在兜底切换（见下条）也失败后发出：
  fallback_attempted 如实表示本次是否试过兜底模型，fallback_models 是试过的模型列表，
  fallback_reason 取 fallback_models_exhausted（试过仍失败）或 no_fallback_candidate（没有可用候选）。
- **兜底模型切换**：`model_failover`——主模型调用最终失败且属于可切换类别时，静默换到
  兜底模型重发，每次切换一帧。发射点：`app/agent/model_failover.py::invoke_with_failover`
  （经 `app/agent/nodes/agent_node_invoke.py` 接入 agent 节点）；消费点：前端
  `streamHandlers/streamFailover.ts`（提示条并持久化为 model_failover segment；段元数据另写
  `respondedModelKey` = to_model，作为本轮实际应答模型。回复底部模型标签优先显示本轮最后一条
  respondedModelKey，旧段缺该字段时回落 toModel；`metadata.modelKey` 仍为用户所选模型，
  模型切换分割线 / 问题导航不受影响）。payload：
  from_model / to_model / reason（transient_exhausted / rate_limited / model_unavailable /
  context_overflow / quota_exhausted / primary_restored）/ source / attempt / max_attempts；子代理另带 worker_id 等身份字段。
  reason=quota_exhausted（0.4.6-2）：这个模型的服务额度用尽（`PROVIDER_QUOTA_EXHAUSTED`，402；文本异常含
  provider_quota_exhausted 字样也算），换模型、不原样重试，该模型进程内排除出随机兜底池 30 分钟
  （`model_failover_hints.QuotaExclusions`）。与账号月度额度 `QUOTA_EXHAUSTED`（归 rate_limited）不同。
  前端段元数据 `failoverFailed=true`（0.4.6-2）：这次切过去的 to_model 也没成功——同轮又从它切走（新帧
  from_model = 上一条的 to_model），或这一轮以 error 帧结束（`streamEnd` 标最后一条）；提示条改口「已尝试改用
  {{to}}，也没有成功」、不给「以后改用」。这一轮有过 reason=model_unavailable 的切换时，收尾顺带刷新模型目录。
  reason=primary_restored 不是故障切换而是切回：from_model 为兜底模型、to_model 为主模型，不带
  attempt / max_attempts；前端显示「已恢复、已切回」提示条（无「以后改用」按钮），该段 respondedModelKey = 主模型。
  同轮只在与上一条提示同一对 from→to 时去重；切回后再次切走会再记一条。
  可切换：瞬时错误重试耗尽、限流 / 配额（429、PROVIDER_RATE_LIMITED、QUOTA_EXHAUSTED）、
  模型不存在或下线（404、MODEL_NOT_*）、上下文超长（CONTEXT_TIER_LIMIT_EXCEEDED 等，只挑窗口更大的模型；
  网关把上游超长压成 VALIDATION_ERROR 时由 `app/llm/proxy/context_overflow.py` 按明确超长文案改判，
  error 帧 code 同步为 CONTEXT_TIER_LIMIT_EXCEEDED，见 `docs/跨仓协作/上下文超长与鉴权错误码映射-联调.md`）；
  不切换：401 / 403、DESKTOP_TOKEN_*、PROVIDER_AUTH_FAILED、409、LeakGuard、参数错误、断网。
  选模型（统一回退顺序，0.4.6-2）：① 目录后继（DAB 目录顶层字段 model_successors：
  `[{from_model_key, to_model_key}]`，to 不在目录里的丢弃）→ ② 可见模型里与原模型显示名相同（去首尾空白、不分
  大小写）的第一个 → ③ 设置页「对话」槽 `assignments.agent` → ④ 设置页「兜底模型链」，跳过本轮已失败与未开通的
  （`app/agent/model_failover_hints.py::preferred_fallbacks` + `model_failover.py::select_fallback_model`；前端目录刷新时的落位与错误条候选
  同一顺序，`src/stores/modelFallbackOrder.ts`）→ ⑤ 都没有时：reason=model_unavailable 不再随机挑，这一轮以
  `MODEL_UNAVAILABLE_NO_FALLBACK` 结束（见 `docs/error-codes.md` §66）；其它原因从已开通模型里随机挑一个没试过的
  （排除额度用尽短时排除表里的）。一轮最多切 3 次（后继 / 同名 / 对话槽也计数）。切换只在本轮内粘滞（state.failover_model），
  下一轮回到用户选的模型。粘滞期间每隔 5 分钟（`PRIMARY_RECHECK_INTERVAL_SECONDS`，
  state.failover_recheck_at 记下次时间），下一次节点调用先用主模型发一次（不退避重试）：成功即清掉粘滞并发
  primary_restored 帧；失败不发帧、不占切换次数，回到兜底模型继续，上下文超长导致的失败本轮不再回试
  （`app/agent/primary_recheck.py`）。续写父请求的 fork 不切换也不回试。换模型会按 model_changed 推进一次 `cache_epoch`。旧前端查表 miss 可忽略。
  提示条文案写明「本轮已由 to 完成；下一条仍用 from」，并带「以后改用 to」按钮：用户点了才把这条
  对话的 `modelByThread` 改成 to_model（不动全局「最近使用」与其他对话；思考档位 to 不支持时按
  `threadEffort.ts::nearestOfferedEffort` 落到最近一档，记入 `effortByThread`），见
  `features/chat/model-failover/adoptFailoverModel.ts`。sidecar 行为不变。
- **断网轮询**：`network_wait` / `network_restored`——主模型调用遇连接失败 / DNS 失败 /
  网络不可达，且对 DAB 主机的 TCP 探测也失败时进入轮询：不计重试次数、不切模型，每 5 秒探测一次，
  恢复后原样重发。探测能连通时按在线处理（上游问题走重试 → 切换）。发射点：
  `app/agent/network_wait.py::wait_for_network`；消费点：前端 `streamHandlers/streamFailover.ts`
  （「网络已断开，恢复后自动继续」，恢复后更新同一 network_wait segment）。`network_wait` 携带
  source / started_at（毫秒）/ poll_interval / max_wait_seconds；`network_restored` 携带 source /
  started_at / restored_at / waited_seconds。轮询可被取消；超过 30 分钟按原错误抛出（不切模型），
  由 `error` 终止帧兜底可见。旧前端查表 miss 可忽略。
- **写到输出上限自动续写**（P-040c）：主对话请求带 `max_tokens_stop=done`，DAB 撞输出上限时照常收尾、
  done 帧回 `stop_reason=max_tokens`。正文写到一半时 sidecar 带续写提示再发，最多续写 4 次，结果合成同一条
  回复（续写调用带 `stabledge:output_continuation` 标签，不新开 model_iteration）；还在思考就撞上限时撤回作废
  的思考（`token_retract`，scope=attempt）、降一档思考强度重发，最多降 2 次，没有更低档时照旧报错（code=max_tokens_truncated）。
  续写 / 降档时透传为 `status` 帧（`status.llmContinuation` / `status.llmThinkingDowngrade:<n>:<上限>`，sidecar 内部
  自定义事件名 output_limit_status）。续写用满仍没写完时发 `output_limit_reached`（无字段，只在主对话），前端在回答
  末尾加一行灰字提示段（segType=output_limit）。发射点：`app/agent/llm_output_continuation.py`；消费点：前端
  `streamHandlers/streamFailover.ts`。旧前端查表 miss 可安全忽略。
- **工作区规则被跳过**：`project_instructions_skipped`——轮次入口读取 AGENTS.md
  规则链失败（超过 32KB、符号链接 / 越界、Host 拒绝、快照校验失败、路由不可用）
  时，本轮按未配置规则继续，并在流的最前面每条失败发一帧。发射点：
  `app/api/agent/invocation.py::load_project_instructions_or_skip` →
  `stream_endpoint.py`；消费点：前端 `features/chat/projectInstructionNotice.ts`
  （输入框上方的警告条，下一次发送时清除）。payload：reason（file_too_large /
  chain_too_large / target_invalid / unsafe_path / host_rejected /
  invalid_snapshot / unavailable）/ detail（截断 300 字符，不含规则正文）。
  写前预检（strict_transport）不受影响，仍然失败即拦。旧前端查表 miss 可安全忽略。
- **本地 MCP 工具调用**：`mcp_tool_started` / `mcp_tool_finished` / `mcp_tool_progress`——
  模型经 call_deferred_tool 调用 mcp__服务器__工具 时，sidecar 在请求宿主 /secure/mcp/call 前后各发一帧，
  与同一调用的 tool_start / tool_result 并存。发射点：
  `app/agent/services/mcp_adapter.py::call_mcp` → stream_event_policy 的 PASSTHROUGH_CUSTOM_EVENTS
  原样转成同名帧（只在主对话；子代理工具集没有延迟元工具，P1 不调用 MCP）。started 携带 tool_call_id / name / server / tool / request_id；
  finished 携带 tool_call_id / name / server / tool / status（ok / error / denied / cancelled）/
  duration_ms / code（仅错误时，LOCAL_MCP_* 错误码，见 docs/error-codes.md §9.7）/ truncated（仅宿主截断了结果时，值为 true）/
  safety_auto_allowed（仅对话安全档为「不进行安全确认」、宿主没弹卡直接放行时，值为 true；审计 approval_source 为 safety_off）/
  server_rule_allowed（仅由服务器级「始终允许此服务器全部工具」规则放行时，值为 true，工具卡标「按服务器放行」；审计 approval_source 为 server_rule；
  同时命中工具级规则时记工具级来源 rule，不带此字段）。
  progress 的 payload 约定为 tool_call_id / name / server / tool / progress（数字）/ total（可选，>0 时前端显示百分比）/
  message（可选，服务器自报文本，宿主与 sidecar 已清洗、单行化并截到 120 字符，前端再清洗一次）。
  progress 的来源：宿主按 progressToken 把服务器的 notifications/progress 记到该调用（只留最新一条，带递增 seq），
  sidecar 在等待 /secure/mcp/call 期间每 250ms 轮询 /secure/mcp/progress（`{call_id, after_seq}` →
  `{update?:{seq, progress, total?, message?}, running}`），有新 seq 才发一帧，即同一调用每秒至多 4 帧；
  发射点 `app/agent/services/mcp_progress.py::forward_progress`（由 call_mcp 包住每次 /secure/mcp/call）。不进模型上下文、不进审计。
  消费点：前端 `features/abilities/mcp/chat/mcpCallState.ts::handleMcpCallEvent`（分发表 `stores/streamHandlers/index.ts`），
  按 tool_call_id 记进内存态 store（不落库，最多 200 条），McpToolCallCard 据此显示进度 / 耗时 / 错误码文案 / 「结果已截断」；
  刷新后退回按工具结果文本解读。审批不另设事件：复用 tool_permission_request，
  附 kind=mcp_tool 与 mcp 字段（server / scope / tool / title / annotations（read_only / destructive /
  idempotent / open_world）/ annotations_self_reported / annotations_source / choices，可选 destination /
  requires_user_interaction / changed_diff / ask_reason），用户选择经审批协议 edits 的
  mcp_decision / mcp_note 回传。ask_reason 只在对话安全档为「不进行安全确认」却仍要问时出现：
  policy_ask（企业策略 ask）/ server_requires（服务器声明此工具每次确认，choices 只有 once / deny）/
  user_ask_rule（用户自己的 ask 规则），按此优先级取一个（这三个是字段取值，不是 SSE type）；sidecar 只透传这三个值，
  前端卡片据此加一行原因说明（`mcp.approval.askReason.*`）。changed_diff 只在工具定义相对已确认快照有变化时出现：
  `{previous, current}`，两侧各含 title / description / input_schema / output_schema / annotations
  （宿主 `ApprovalCard.changed_diff` 由 sidecar `app/mcp/approval_diff.py` 清洗：去控制字符、description ≤ 2048 字符、
  Schema 序列化 > 8 KB 只留顶层属性名；previous 可为 null）；前端 McpApprovalCard 用 McpToolDiff 只列变了的字段。
  宿主 /secure/mcp/call 的 approval_required 响应形如 `{status, approval:{…卡片…}}`，sidecar 读 approval 字段（兼容平铺）。
  旧前端查表 miss 可安全忽略。
- **`mcp_approval_released`（等待中的 MCP 确认卡被自动放行）**：同一对话里一张 MCP 卡选了会留下放行记录的选项
  （thread / always_tool / always_server）且带审批重试成功后，sidecar 唤醒同一服务器还在等用户的其他 MCP 卡；
  被唤醒的卡各自不带审批、换新 request_id 再调一次宿主 /secure/mcp/call（call_id 不变，宿主照规则重新判定）。
  宿主不再要审批时直接用这次的结果，并发这一帧；宿主仍要审批时同一张卡接着等（截止时间不变，不另弹新卡、不发帧）。
  payload：tool_call_id / name / server / tool / approval_id（被放行那张卡的 approval_id）。
  发射点 `app/agent/services/mcp_adapter.py::_approve_and_retry`（唤醒见 `mcp_approval.py::nudge_waiting_cards`，
  等待与复查见 `approval_recheck.py`）→ stream_event_policy 的 PASSTHROUGH_CUSTOM_EVENTS 原样转成同名帧（只在主对话）。
  消费点：前端 `features/abilities/mcp/chat/mcpApprovalReleased.ts::handleMcpApprovalReleased`（分发表
  `stores/streamHandlers/index.ts`），把仍为 pending 的那张 tool_permission 段标为 approved（与用户点「允许」同一终态）
  并撤掉它的常驻桌面通知；用户已作答或已失效的卡不改。不新增错误码。旧前端查表 miss 可安全忽略（卡片会在本轮结束时转失效）。
- **安装审批卡（mcp_install / cli_install 共用）**：不另设事件，复用 tool_permission_request，
  附 kind=ability_install 与 approval_scope=single_call，卡片载荷就是 tool_input：
  `{kind:"ability_install", subject:"mcp"|"cli", preview_token, items:[{name, command, args[], env_names[],
  source:"config"|"winget"|"npm"|"pip", risk[]}]}`。env 只有变量名，从不带值；risk 由宿主评估
  （launcher_not_allowlisted / relative_command / has_env_secrets），sidecar 原样转述。只能加可选字段，不能改名或删字段。
  发射点 `app/install_approval/ask.py::ask_install_approval`（allow_session_wide=False、turn_wide_allowed=False、
  timeout_category=install），由 `app/tools/mcp_install.py` 的 commit 调用。消费点：前端
  `features/abilities/install-approval`（`installApprovalOf` 缩窄载荷，`components/Chat/chatCards/approvalDecisionKinds.tsx`
  与 MCP 工具卡一起登记分派），只有「批准安装」/「拒绝」两个按钮，scope 恒为 once；载荷不完整时给只能拒绝的兜底卡（Q359）。
  旧前端认不出 kind 时显示通用确认卡，同样只给单次允许 / 拒绝。
- **用户消息回写**：`user_message_definition`——本轮用户消息实际发给模型的全文
  （含 sidecar 追加的技能点名、代码引用、方案上下文、丢图提示）与 definitionState，
  在流的最前面发一帧；续跑请求没有用户消息，不发。发射点：
  `app/api/agent/invocation.py::prepare_invocation` → `stream_endpoint.py`；消费点：
  前端 `stores/streamHandlers/streamDefinition.ts`，写进本轮用户段的
  `metadata.modelContent`（与气泡原文相同时不存）与 `metadata.definitionState`，
  下一轮 `historyAssembly` 原样回放并把 definition_state 随历史项交回。payload：
  model_content / definition_state（`{"v": 1, "keys": {键: 值指纹或 null}}`）。
  旧前端查表 miss 可安全忽略，代价是下一轮回放的仍是未加工版本。
- **工具结果提醒**：`tool_result_reminder`——轮中某次工具调用的路径新激活了技能时，
  sidecar 在这条工具结果末尾追加 `<definition-reminder>`（内容与 head 同格式），
  并发一帧告知前端。发射点：`app/agent/nodes/definition_reminder.py`（tool_node
  执行完毕后）→ `stream_routes.py`；消费点：`streamDefinition.ts::handleToolResultReminder`，
  写进 call_id 对应工具结果段的 `metadata.definitionReminder` 与
  `metadata.definitionState`，段的 content 不变（卡片不显示提醒）；下一轮 `historyAssembly`
  把 definition_reminder / definition_state 随 tool 历史项交回，sidecar 用
  `definition.tool_result_content()` 拼回结果末尾，与运行时逐字节一致。payload：call_id / reminder /
  definition_state / model_content（可选）。旧前端查表 miss 可安全忽略，代价是下一轮由 head 重发一次 skills。
  - model_content（Definition 收尾 R1；字段名不加反引号，理由同 usage 条）：本批结果被单条截断或总预算裁剪过时，模型实际看到的
    正文（预算后、转义前；插件工具经 `_sanitize_tool_output` 脱敏后才发出；运行时已用同一函数脱敏过，流层再过一次幂等）。只有被改过的结果才带；
    没有 reminder、只有 model_content 时同样发帧，此时 reminder 为空串。前端存进该段
    `metadata.modelContent`，下一轮作为 tool 历史项的 model_content 交回，message_builder 优先用它回放；
    缺失时（旧数据）对 content 重做一次单条截断兜底。
  - image_injection（回放一致性 B'；字段名不加反引号，理由同上）：本批有产图工具（截图 / view_image / 生图）时，
    随第一个产图调用的 call_id 发一帧，值为当时的附图决定 {text: 附图消息的文字索引原文, paths: 实际附上的图片路径}；
    paths 为空表示当时没附图（非多模态模型 / 全部失败）。发射点 `definition_reminder.announce_image_injection`；
    前端存进该段 `metadata.imageInjection`（`entities/chat/toolImageInjection.ts`），下一轮作为 tool 历史项的
    additional_kwargs.image_injection 交回，image_injection_replay.py 只从当时的图片缓存重建附图消息（不重读文件、不重新压缩）；
    缓存取不到时打 IMAGE_REPLAY_CACHE_MISS 告警并退回按工具输出重算，旧数据没有该字段时同样重算。
- **技能结果被拒、已换占位**：`skill_result_withheld`——DAB 发现某个技能工具结果没通过校验、拒绝整轮请求时
  （Q279），sidecar 按 DAB 给的 tool_use_id 把这些结果换成占位文本、自动重发一次，并发一帧告知前端。
  发射点：`app/agent/nodes/agent_node_invoke.py::_send_withholding_skill_results` → `stream_event_policy.py`
  的 PASSTHROUGH_CUSTOM_EVENTS；消费点：`streamDefinition.ts::handleSkillResultWithheld`，把 call_ids 对应工具结果段的
  `metadata.modelContent` 改成占位文本（卡片显示不变），下一轮回放不再带被拒的原文；graph state 里同一批
  ToolMessage 也已换成占位。payload：call_ids（字符串数组）/ model_content（占位文本）/ worker 身份字段（主对话为空）。子代理树里的这一事件不在白名单，不外发到父对话。
  只替换要原样透传的技能结果（load / read_section / read_file / list_files 且不超过 2048 字节，见 `app/agent/skill_identity.py`）；
  同一个 call_id 有多段结果时前端只改最后一段。重发后又被拒、且被拒的是另一条结果时，先把它换成占位并发本帧（不再重发），
  再以 `SKILL_RESULT_RETRY_FAILED` 结束。DAB 没给 tool_use_id、或给的 id 不是要透传的技能结果时不发本帧，本轮以 `error` 帧结束
  （`SKILL_RESULT_RETRY_FAILED` / `SKILL_RESULT_UNLOCATABLE`，见 `docs/error-codes.md` §8.1）。旧前端查表 miss 可安全忽略，代价是下一轮回放仍带原文、再触发一次替换；
  派发失败同理（sidecar 记 warning）。
- **主对话运行中插话**：`user_steer_applied`——用户在主对话生成中点排队消息的 ↑，前端经宿主
  命令 agent_thread_steer（`commands/agent/steer.rs`）→ sidecar `POST /api/v1/agent/steer` 投进收件箱（`app/agent/user_steer.py`，
  按 thread + stream 分桶、同一 steer_id 幂等），主图从工具回到思考前的 `nodes/background_inbox.py` 检查点把它
  作为用户消息接在本批工具结果之后（团队、无人值守、远端渠道的轮次不接）。注入时发一帧。发射点：
  `app/agent/nodes/user_steer_inbox.py::take_user_steers` → `stream_routes.py`；消费点：前端
  `stores/streamHandlers/streamUserSteer.ts`：按 steer_id 去重，从队列删掉该项，写一条独立的插话
  用户段（turnId `<root>-steer-N`，`metadata.userSteer.steerId`，`metadata.modelContent` /
  `metadata.definitionState` 同轮初用户段），之后的回答换到 `<root>-run-N`，落库与回放顺序为
  工具结果 → 插话 → 回答。payload：steer_id / content（用户原文）/ model_content（发给模型的全文）/
  definition_state（不走分段管线时为 null）。旧前端查表 miss 时插话不显示、也不会出队，轮末仍按普通
  排队消息再发一次（旧前端不会调用 steer，实际不发生）。
  - unconsumed_steer_ids（`done` 帧附加字段，字段名不加反引号，理由同 usage 条）：流收尾时收件箱里没被
    取走的插话 id，前端把这些挂起项还原成普通排队项；收尾后再投递一律 not_running。error / 取消 /
    断流没有这份列表，前端对仍挂起的项先 probe（`/steer` 的 probe=true，只查已注入记录，TTL 30 分钟），
    已注入就补写插话段，查不到才还原——以 sidecar 为准，绝不重发。
- **轮中后台送达**：`midround_delivery_applied`——后台子代理的结论或 ask_main 提问在本轮还没结束时
  送达：主图在 `nodes/background_inbox.py` 检查点（工具 → 思考之间）把它作为系统用户消息注入，每注入
  一条（结论一条、提问一条，同一检查点最多两帧，结论在前）发一帧。帧结构的真相源是
  `protocol/agent-v1/midround-delivery.schema.json`（contract id agent-midround-delivery-v1，
  codegen:app-protocol 生成 `src/generated/midRoundDeliveryProtocol.ts`、
  `python/app/agent/generated_midround_delivery.py`、`src-tauri/src/commands/agent/generated_midround_delivery.rs`）。
  发射点：`app/agent/nodes/midround_delivery.py::announce`（自定义事件经 `stream_event_policy.py`
  透传表 → `stream_routes.py`）；宿主透传并记账（`commands/agent/stream_midround.rs`）；消费点：前端
  `stores/streamHandlers/streamMidRoundDelivery.ts`。payload：schema_version（1）/ delivery_id（每次注入
  新生成，前端据此去重）/ system_origin（subagent_results 或 peer_message）/ content（展示原文，即
  轮末唤醒轮同款送达正文）/ model_content（发给模型的全文，含 definition foot；不分段管线时为
  原文或旧标签文本）/ worker_ids（本条涉及的子代理 / 后台任务 id）/ peer_messages（可选，只有
  peer_message 带，见下）。前端写一条系统轮用户段
  （turnId `<root>-steer-N`，与插话共用 N 的编号），metadata：systemOrigin（=system_origin）、
  midRoundDelivery（协议 `MidRoundDeliveryMarker`：delivery_id / worker_ids）、modelContent
  （与 content 不同时才写），之后的回答换到 `<root>-run-N`；落库与回放顺序为工具结果 → 送达 → 回答，
  界面画成与轮末送达同样的提示条（带段 id 作查找锚点）并标「轮中送达」，重载后从段恢复。
  对话导出 Markdown（`features/chat/markdown-export`）时这条系统轮的标题同样标出「系统消息 · 轮中送达」
  （i18n `exportMarkdown.systemMidRound`；导出 metadata 白名单只放行 midRoundDelivery 标记，modelContent 不导出）。
  本轮已被用户中止时检查点不取结论、不发帧，结论留给轮末唤醒轮；帧外发失败只记日志、不重发，
  由下面的补写通道兜底。旧前端查表 miss 可安全忽略，代价是界面上看不到这条送达，下一轮历史里也没有它。
  - midround_deliveries（收尾帧附加字段，协议 `MidRoundDeliveryLedger`）：本条流已注入的送达清单，
    每项与上面的帧同形。sidecar 外发帧前先记进内存账本（`app/agent/midround_ledger.py`，按
    (thread_id, stream_id) 记，TTL 30 分钟、每条流 32 条、最多 256 条流），`done` / `error` 帧有送达时带上；
    宿主转发终止帧前并入它观察到的送达帧，用户停止 / 读流出错 / EOF 没等到收尾帧而自合成 aborted done 或
    UPSTREAM_DISCONNECT error 时，先经 `POST /api/v1/agent/midround-deliveries`（`api/agent/midround_routes.py`，
    回环 + shutdown token，只读；body `{thread_id, stream_id}`，返回 `data.midround_deliveries`，超时 2s，
    查不到只用观察到的）取账本附上。清单按 delivery_id 去重。前端
    `stores/streamHandlers/streamMidRoundReconcile.ts` 在 `streamEnd` 里补写还没有段的那几条（排在本轮末尾、
    各占一个 `<root>-steer-N`，与断流补写插话同口径），已有段的跳过，所以补写与正常帧同时到达只落一段；
    之后随收尾整轮保存。旧流晚到的终止帧被 streamEnd 的权威流校验跳过，不补写。
  - headless / 渠道（远端控制）轮次没有前端，由宿主落段：`commands/agent/headless_midround.rs` 把送达帧、
    收尾帧上的 midround_deliveries、以及读流出错 / EOF 没等到收尾帧时同一个查询路由取回的账本
    （`stream_midround::fetch_ledger`，`headless::collect_reply` 的 recover）按 delivery_id 放进本轮 `TurnTranscript`，
    经 headless 进度回调（on_progress）→ `channel_threads::replace_turn` 随整轮落库。段形状与前端同口径
    （`storage/channel_midround.rs`：系统轮用户段，metadata systemOrigin / midRoundDelivery / modelContent，
    `<root>-steer-N` / `<root>-run-N`），桌面端打开渠道对话同样画出「轮中送达」；下一轮渠道历史里它以 human
    角色回放 modelContent。发回渠道对面的仍只有最终回复文本，送达段不外发。
  - **跨对话插话**（system_origin=peer_message）：另一条对话的 Agent 用
    `conversation(action="send"|"reply", delivery="steer")` 发来的信。宿主先落库，再只认领这一条
    （`peer/steer.rs`，认领 id 前缀 psteer_），按 `kind="peer"` 经同一个 `POST /api/v1/agent/steer` 投进收件轮的
    收件箱（steer_id 就是认领 id，text 是宿主渲染、已中和伪造标签的 `<peer-message>`，peer_messages 是信件视图）。
    检查点先注入系统送达、再注入 peer 插话、最后用户插话（`nodes/peer_steer_inbox.py`）；消息与普通来信轮
    同形：没有 body、不带 from=user，foot 键 peer_message（`PEER_FOOT_GUIDE` + 来信）。帧的 delivery_id
    是认领 id、worker_ids 为空、content 是信件正文、peer_messages 是信件视图（与 `PeerMessageView` 同形，
    缺少时前端当作坏帧）。宿主转发这一帧、或收尾帧 midround_deliveries 里带着它时按认领 id 结算为已送达
    （`stream_midround::peer_steer_ids` → `peer::steer::mark_applied`，幂等）；桌面流结束仍没送达的（这一轮不接
    插话、注入前就停了）由 `peer::steer::stream_ended` 释放并广播 peer_inbox_changed（§2.27），按普通来信送。（本段在 SSE type 真源区内，非 SSE 的标识符不加反引号。）
    sidecar 关流时 peer 插话直接丢弃，`done` 帧的 unconsumed_steer_ids 只回用户插话。前端把帧里的
    peer_messages 写进段 metadata `peerMessages`（与排队来信轮同一个键），气泡按来信画并在首行标「插话」
    （i18n `peer.steerTag`）。
- **保活心跳**：`ping`（长任务贯通 P0-B）——sidecar 在图静默期（模型长思考 /
  工具长执行，无任何业务事件）每 15s 补发一帧，仅用于喂活宿主 / 下游空闲计时
  并维持前端 loading；不携带业务数据。宿主按 type 字段原样透传；前端
  `streamHandlers` 显式登记为 no-op（查表命中后不改变任何状态）。同一保活语义
  也存在于上游 `DAB→sidecar` 与 `model-hub→DAB` 两跳（type=ping），但
  那两跳的 ping 在 sidecar / DAB 内部被消费、不会出现在本 agent_stream 通道。
- **Host 控制面**：`quota_settlement`——Sidecar 对 AgentBackend `done` 中的
  settlement 做 schema/request-id 校验后发出；Rust Host 核对本次 Host request ID、
  幂等写入本地 ledger 并剥离该帧，前端事件流不可见。Host 不根据
  `done/error/EOF/取消` 推断配额终态。
- **企业额度快照**：`enterprise_quota`——Sidecar 把 DAB `done.quota`（元/月字符串
  快照）原样中继；Host 转发前端，账户菜单原子替换当前企业额度。与
  `quota_settlement` / `usage` 分离，不得混用。
- **结算待确认**：`usage_accounting_pending`——DAB 在模型输出自然收尾后未能同步把
  用量落到 UB 时，用 `error{code=USAGE_ACCOUNTING_UNAVAILABLE}` 代替 `done`；回答
  内容完整、用量已持久化到 DAB outbox 后台补投。Sidecar **不**把它当失败 raise
  （否则已流出的工具调用不会执行、多步任务被计费抖动打断），而是发出本事件
  （字段 code / settlement_event_uuid / attempt_id / request_id）后按 `done`
  正常收尾。前端据此标记"结算确认中"并异步轮询 `GET /usage-settlements/{id}`，
  **不阻塞**下一轮发送；Host 原样转发。
- **企业 Skill 已跳过**：`skill_skipped`——新版 DAB 发现某条 tool_result 引用的企业
  Skill 版本已不可执行时跳过它、照常推理（不阻塞对话），流式下发同名事件（每条被跳过的
  结果一条，可能先于首个 thinking / delta / done，也可能紧贴 done / error，ping 可能更早），
  非流式 /llm/chat 响应体带 skills_skipped 数组（元素同字段、无 type，仅有跳过时出现）。
  Sidecar 白名单透传 6 个字段：skill_uuid / version_uuid / tool_use_id / code
  （SKILL_VERSION_NOT_EXECUTABLE）/ reason（version_not_executable）/
  availability_revision（正整数或 null）。前端无条件立即同步企业 Skill 目录（sync_pull_now，
  不经宿主版本号比较）：availability_revision 是单个 version_uuid 的可用性行版本号，与
  revisions 里的目录修订号不是同一计数，且 DAB revisions 有约 10s 缓存，所以 revision
  只用于去重和日志。同一轮内提示按 skill_uuid 只显示一次，同步按 version_uuid + revision
  只触发一次；在输入框上方给出非阻塞提示，不写红色错误条。Host 原样转发，旧前端查表 miss 忽略。
- **终结**：`done`（含 `reason="aborted"` 取消变体）/ `error`

旧版 DAB 的「Skill 已下线」兜底（不是独立事件）：旧版不发 skill_skipped，而是整轮失败——
非流式 HTTP 409 `{"detail":{code, category, ...}}`，流式 HTTP 200 内单个顶层 error 事件。
Sidecar 仅在 409 且 category 为 dab_encryption_skill 时原样透传该 category（其余 category
仍本地重算），error 帧带 code + category；前端两者同时命中才按「Skill 已下线」处理：触发
一次 sync_pull_now、错误条换成「已同步列表，请重试」文案，**不自动重发**、不改输入框。

Skill 脚本沙盒首次铺授权进度（不是独立 SSE type，故不进上面的列表；0.4.5，仅 Windows）：宿主对 run_script 返回
`SKILL_SCRIPT_SANDBOX_PREPARING`（503，带 progress = 已处理对象数）时，sidecar 发自定义事件
`skill_script_sandbox_preparing` 并重试同一调用，累计不超过 `SKILL_SCRIPT_SANDBOX_PREPARE_MAX_SECONDS`（1800 秒）。
发射点：`app/tools/skill_script_prepare_wait.py::call_until_prepared` → `stream_event_policy.py` 的
PASSTHROUGH_CUSTOM_EVENTS，**翻译成 `status` 帧**。payload：`{"text": "@i18n:status.sandboxPreparing:<processed>"}`；
上次铺到一半中断、这次接着铺时宿主返回 `SKILL_SCRIPT_SANDBOX_PREPARE_RESUMING`，同一事件的 payload 换成
`{"text": "@i18n:status.sandboxResuming:<processed>"}`（「…还没准备好：上次准备中断了，正在接着准备」）；
消费点：前端状态条 `localizedStatus.ts`（参数名 processed），手机状态行 `bridgeStatusText.ts` 复用同一翻译。
子代理树里的这一事件不在白名单，不外发到父对话。用户停止当前工具调用即取消 sidecar 协程、不再重试，宿主后台
任务没有等待者 30 秒后自行停下（下次续铺）。

#### 2.1.2 流式终态契约与三段超时口径（Claude tool_use 静默中断修复）

`done` 必须代表"上游明确宣告的完整终止"，`error` 必须承载可分类的稳定标记；
任何一跳都不得把"流被截断"洗成正常 `done`（假成功会绕过全部重试守卫，任务
静默终结）。三层守卫与稳定错误标记：

- **model-hub**（`messages_application_service._stream_and_record`）：provider
  行流自然耗尽但未见 `message_stop` → 注入 `upstream_disconnect` 结构化
  error 帧；中途 `ReadTimeout` → `timeout_error` 帧（既有）。
- **DAB**（`models/model_hub/llm_stream.py` + `api/llm_routes.py`）：行流耗尽
  且无 `message_stop`/`stop_reason` → 抛 `upstream_disconnect` StreamError 转
  error 帧；`stop_reason=max_tokens` → `max_tokens_truncated` error 帧（输出
  上限截断**不是完成**，不发 done）；正常完成的 `done` 帧携带可选
  `stop_reason` 字段（`end_turn` / `tool_use`，旧消费方忽略未知字段）。
- **sidecar**（`app/llm/proxy/tool_call_guard.py`，由 `stream_events.py` 在 `done` 时调用）：
  校验流式累加的 tool_call args——非法 JSON，或 `text_file` 缺 `action`、旧名
  `file_create`/`file_modify` 缺必需字段 → 抛 `IncompleteToolCallError`
  （文案带 `incomplete_tool_call`，可重试，见 `RETRYABLE_ERROR_MARKERS`）。告警日志带
  `done` 帧的 `stop_reason`、`usage.output_tokens` 与顶层字段名，不记 args 正文。
  例外两种不按截断处理（2026-10-26 空字符串参数丢失死循环）：
  - **值缺失**（字符串外 `:` 后紧跟 `}` / `]` / `,`，即上游丢了 `""`）：流式累加时由
    `tool_args_repair.ToolArgsScanner` 逐片补上 `""`，补过的片段照常下发，done 时记
    `tool_args_empty_value_repaired`（只记工具名与长度）。
  - **结构完整但仍不合法**（括号配平、以 `}` 收尾）：不抛错，记 `invalid_tool_args`，清单挂在
    收尾 chunk 的 `additional_kwargs["invalid_tool_args"]`；agent 节点把这些调用以空参数留在
    `tool_calls` 里，工具节点不执行、直接回错误结果（带解析位置与参数结尾），走
    `unexecuted_tool_result` 补发给前端。

重试与纠偏分层：`upstream_disconnect` / `incomplete_tool_call` / `timeout_error`
按瞬时错误退避原样重发（`app/agent/llm_retry.py::ainvoke_with_retry`）；
`max_tokens_truncated` 非瞬时，与重试耗尽的 `incomplete_tool_call` 一起进入分块纠偏
（`app/agent/llm_truncation_repair.py::ainvoke_with_truncation_repair` 注入
"骨架 + 分块补全"内部指令，上限 `MAX_TOOL_CALL_REPAIR_ATTEMPTS`，超限由 `error`
终止帧兜底可见）。截断可复现时提前止损：连续 `IDENTICAL_TRUNCATION_STOP_AFTER` 次断在
同一工具、同一 args 长度即停止原样重发；纠偏后仍断在同一处则不再继续纠偏
（2026-10-26 实测同一处断 27 次、空转近 9 分钟）。参数短于
`CHUNKED_WRITE_REPAIR_MIN_ARGS_CHARS` 的截断不是输出过长，不注入分块纠偏、直接抛出。

三段超时口径（容易被误述为"15 分钟总超时"，实际是三类不同计时器）：

| 链路 | 计时器 | 口径 |
| --- | --- | --- |
| sidecar→DAB / DAB→model-hub | read 看门狗 60s | 相邻两帧最大空闲；被下述心跳喂活，正常长思考不会触发 |
| model-hub→DAB→sidecar | 心跳 15s | 上游静默期注入 `ping` 帧，持续重置下游 read 看门狗 |
| model-hub→provider | 静默预算 900s（15 分钟） | provider 真实无输出的上限（`timeout_ms`），超过发 `timeout_error` |

#### 2.1.3 Plan 卡内修改与方案状态（0.4.5 Plan P2，追加）

本节只登记字段与状态值，不新增 SSE `type`（§2.1.1 只列 type 值）。

- 请求：修改仍发 `chat_mode=plan`，旧方案放进 `plan_context`，并额外带
  `intent: "revise"` 与 `revise_of: <旧 plan_id>`（常量：sidecar `api/agent/plan_revise.py`
  `PLAN_CONTEXT_INTENT_KEY` / `PLAN_INTENT_REVISE` / `PLAN_REVISE_OF_KEY`，前端
  `entities/chat/planConstants.ts` `PLAN_CONTEXT_INTENT`）。Host 把 `plan_context` 当
  `serde_json::Value` 原样透传（`src-tauri/src/commands/agent/request.rs` 的
  `SendMessageRequest.plan_context` → `SidecarMessageRequest.plan_context`），不新增顶层请求字段。
  sidecar 只在 `intent == "revise"` 时按修改处理：旧方案（含已答问题）进规划输入，不当作待执行方案；
  执行方案 / 续写带的 `plan_context` 行为不变。
- `plan_done` 新增可选 `supersedes`（被替代的旧 plan_id），新方案 `plan.supersedes` 同值；
  新方案继承旧方案的 `answered_questions` 与 `original_request`。前端收到后把旧卡置为
  `superseded`；旧前端忽略该字段，旧卡保持原状态。
- **Plan 方案状态**（`StoredPlan.status`，前端持久化在 plan 段 metadata）：
  `awaiting_confirmation` / `executing` / `handed_off` / `superseded` / `completed` / `abandoned`。
  `handed_off`（执行轮正常结束，进度交给 agent 的 todo 清单）与 `superseded`（被修改后的新方案替代）
  只由前端写入；只有 `awaiting_confirmation` 可执行。

#### 2.1.4 输入框「/」能力引用（`explicit_capabilities`，追加）

本节只登记请求字段、消息 marker 与 metadata 键，不新增 SSE `type`。

- 请求：`agent_send_message` 的 `SendMessageRequest` 新增可选 `explicit_capabilities: [{ kind, target }]`，
  `kind` 取 `plugin` / `mcp_server` / `mcp_tool` / `cli`（宿主 `request/capability_ref.rs::CapabilityRefKind`，
  sidecar `api/agent/capability_contracts.py::CAPABILITY_KIND_*`，前端 `features/chat/capability-mention/ref/constants.ts`
  `CAPABILITY_KIND`，三处同值）。`target`：插件 = plugin_id，MCP 服务 = 服务器名，MCP 工具 = `mcp__<server>__<tool>`，
  CLI = 登记名。宿主不做业务判断，缺省或空列表时不写进发给 sidecar 的请求；未知 `kind`、缺 `target` 反序列化即失败。
  sidecar 侧 `CapabilityRef` 禁止多余字段，`target` 长度 1～`CAPABILITY_TARGET_MAX_CHARS`（256）。
- 来源：只从输入框里的结构化 chip 提取（`extractCapabilityRefsFromEditable`），按 `kind:target` 去重；手打或粘贴进
  正文的 marker 不进这个字段。插件不进 `explicit_skills`：前端发送时先把点名的插件并入本对话的点亮集合
  （`pluginActivationStore.activateForThread`，与顶栏插件选择器共用 `activatedByThread`，只收目录里的按需插件），
  再随 `activated_plugin_ids` 下发。
- 消息正文 marker：`<plugin:["标题","plugin-id"]>`、`<mcp:[...]>`、`<mcp-tool:[...]>`、`<cli:[...]>`，正文是
  JSON 数组 `[title, target]`，清洗口径与 `<conversation:...>` 等工作区引用相同（`<` `>` 换成 `_`、换行折成空格、
  标题截到 120 字）。气泡里合法 marker 都渲染成 pill；问题导航标题里去掉。
- 用户段 metadata：`explicitCapabilities: [{ kind, target }]`（`META_EXPLICIT_CAPABILITIES`）。撤回回填 / 编辑气泡 /
  排队编辑时，只有这里记过的 marker 才还原成 chip，其余保持文本；输入框草稿与剪贴板的 `ChipHints` 用
  `capabilities: ["kind:target"]`。
- foot：sidecar 在用户消息 foot 写 `requested_capabilities`（`definition_keys.FOOT_REQUESTED_CAPABILITIES`，排在
  `requested_skills` 之后），逐条列出可用性。插件按本轮 `plugin_bindings` 判断，可用时给 `skill(load)` 用法；MCP 服务 /
  工具 / CLI 分别查宿主索引、`describe`、CLI 索引；会话模式不允许本地能力（非 Agent Lite / Complex、团队、Task Builder、
  专注）时 MCP / CLI 标 `mode_blocked`，且不请求宿主。不可用原因：`mode_blocked`、`plugin_not_enabled_for_this_turn`、
  `not_available`、`host_unavailable`、`invalid_name`。团队与任务画布沿用旧格式，不写此键。
- 菜单数据（前端内部，不跨进程）：`useCapabilityCatalog` 给出四类条目与不可用原因码 `plugin_disabled`、`mcp_disabled`、
  `mcp_untrusted`、`mcp_policy_blocked`、`mcp_config_invalid`、`mcp_no_tools`、`tool_disabled`、`tool_pending_review`、
  `cli_not_found`、`cli_error`、`cli_disabled`、`mode_blocked`，提示码 `mcp_faulted`、`mcp_backoff`、`cli_on_demand`；
  打开期间订阅 `mcp_server_status` / `mcp_catalog_changed` / `mcp_policy_changed` / `cli_catalog_changed`（均为既有事件）。

#### 2.1.5 插件来源轮次（`plugin_origin`，Q459，追加）

本节只登记请求字段，不新增 SSE `type`。

- 请求：Agent 发送请求（前端 → 宿主 → sidecar）新增可选 `plugin_origin: { plugin_id, instance_id, run_id, surface_kind }`，
  `surface_kind` 取 `workspace` / `page` / `window`（sidecar `api/agent/plugin_origin.py::SURFACE_KIND_*`）。只有插件发送通路
  （`agent.lite.send` / `agent.trigger`）会带；宿主在发送命令里按 `instance_id` 复核插件会话与授权，以会话为准覆盖
  `plugin_id`、`surface_kind`，再转给 sidecar。宿主 `SendMessageRequest` / `SidecarMessageRequest` 与前端发送通路的同名字段
  由各自开发线补齐（`src/generated/*` 走 codegen）。
- sidecar 校验（`PluginOriginRequestFields`，`MessageRequest` 的基类层）：带 `plugin_origin` 时这一轮只能是一次普通的
  Agent Lite 发送，即 `chat_mode == "agent"`，且 `harness`、`task_builder`、`unattended`、`resume`、`harness_resume`、
  `compact_only` 为 False，`focus`、`team`、`system_origin`、`plan_context` 为 None；不符返回 422，错误信息只带拒绝原因
  （`plugin_origin.py::REJECT_*`），不带正文。`plugin_origin` 子对象禁止多余字段，三个 id 至少 1 字。
- 编排：`invocation.prepare_invocation` 调 `resolve_harness` 时，插件来源轮次的编排请求压成 False（422 之后的第二层）。
- 审批：Skill 声明的 allowed-tools 只起限制作用（白名单外写类调用追加确认、未授权 `plugin_worker` 硬拦），不放宽常规审批；
  插件来源轮次照常带上，不置空。
- 没带 `plugin_origin` 的请求行为不变。

#### 2.1.6 sidecar 内部事件 → SSE 帧（事件总线，0.4.6 去 LangGraph 阶段2）

本节只登记 sidecar 内部的映射，不新增 SSE `type`；改造前后 SSE 帧逐帧逐字节一致（差分场景 27 个对黄金文件）。

- **总线**：`python/app/agent/eventbus/`。内部事件是 `BusEvent`（`se.bus_event/1`，纯 JSON），按 kind 分
  model_start / model_delta / model_end / model_error、tool_start / tool_end / tool_error、custom，执行器的
  node_start / node_end（`se.run_event/1`）内嵌在里面。每个事件带发出时的 run 栈（scope：graph / node / model / tool /
  subagent / team_member / hidden；fork 技能的子图是嵌套的 graph 层）和当时的 `RunContext`（`se.run_context/1`：thread_id、请求 metadata 等）。
- **生产**：模型层（`llm/proxy` 包装器）和工具层（`nodes/tool_execution` 包 `tool.ainvoke` 的那段，经 `tool_bus`）
  直接 emit；业务代码的自定义事件只走 `eventbus.dispatch(name, data, *, warn, strict)`，name 只能取
  `eventbus/names.py` 的常量。LangChain callbacks、`astream_events`、`adispatch_custom_event` 已全部下线。
- **消费**：主流 `api/agent/stream_routes._react_event_stream`（模型 / 节点 / 工具分支）、
  `stream_custom_frames.custom_event_frame`（custom 分支）、`compact_stream.background_compact_frame`（后台压缩）；
  子代理 `tools/delegate_stream.consume_subagent_events` 把子图事件翻成 worker_* 自定义事件再 dispatch 到父流。
- **子树**：run 栈里有 subagent / team_member scope 的事件算子树事件。非 custom 的子树事件主流一律不发（子代理过程由
  worker_* 帧承载）；子树 custom 事件默认拒绝，只放行审批卡、提问卡（带 worker 身份）、按
  `stream_event_policy.WORKER_SCOPED_CUSTOM_EVENTS` 改名的 worker_* 帧，以及 `WORKER_PASSTHROUGH_CUSTOM_EVENTS` 里的事件。
- **没有出口**（不在任何一轮里、后台任务、未给 sink 的 detached scope）：非 strict 的派发直接丢弃；strict 的派发
  （审批、提问、画布 RPC、todo_write）抛 `NoEventTargetError`，调用方立刻收尾，不白等到超时。后台子代理在本轮还活着时
  经派发时的 context 发回本轮，本轮结束后由 `delegate_background_launch.route_event` 收进后台缓冲。
- 隐藏的辅助模型调用（model_* 带 hidden，如压缩摘要）连 model_start 都不进流；节点在 `HIDDEN_LLM_NODES` 里的
  model_delta 不出 thinking / token。

| 内部事件 | 条件 | SSE 帧 | 翻译位置 |
|---|---|---|---|
| model_start | 节点是 agent | 不出帧；推进 model_iteration_id，插件绑定时清门控缓冲并按需发 `token_retract` | stream_routes |
| model_delta | 非 hidden、节点不在 HIDDEN_LLM_NODES | `thinking` / `token` / `tool_delta` / `thinking_blocks` | stream_routes + `stream_chunks` |
| model_end、model_error | — | 主流不出帧（错误走重试事件或 `error` 终止帧） | — |
| node_start / node_end | 节点在可见节点表里 | `node_start`（有文案时另发 `status`）/ `node_end` | stream_routes |
| tool_start | — | `tool_start` | stream_routes |
| tool_end | — | `tool_result`，随后补发待发的 `file_output` | stream_routes + `tool_result_frame` |
| tool_error | 工具抛异常（没有 tool_end） | `tool_result`（output 为 `tool_error_text` 拼的失败回执），随后补发 `file_output` | stream_routes |
| custom `unexecuted_tool_result` | 被拦下、没执行的调用 | `tool_result`（带 executed: false） | stream_custom_frames |
| custom `tool_result_reminder` | — | `tool_result_reminder` | stream_custom_frames |
| custom `worker_spawned` / `worker_done` / `worker_state` | — | 同名 | stream_custom_frames |
| custom `worker_thinking` / `worker_token` / `worker_tool_start` / `worker_tool_result` | 由子图的 model_delta / tool_* / unexecuted_tool_result 翻来 | 同名 | delegate_stream → stream_custom_frames |
| custom `tool_permission_request` | 子树里另带 worker 身份 | 同名 | stream_custom_frames / `stream_event_policy.subtree_custom_frame` |
| custom `ask_user_question` | 子树里另带 worker 身份与来源 | 同名 | 同上 |
| custom `todo_update` | 子树里改名 | `todo_update`；子树 `worker_todo_update` | 同上 |
| custom `usage_update` | 补 usage_segment_id / mode_signature；子树里改名 | `usage`；子树 `worker_usage` | 同上 |
| custom `cache_epoch` | 子树里改名 | `cache_epoch`；子树 `worker_cache_epoch` | 同上 |
| custom `compact_started` / `compact_done` / `compact_failed` | 子树里改名 | `compact_started` / `compact` / `compact_failed`；子树 `worker_compact_*` | 同上 |
| custom `compact_background_started` / `compact_applied` / `compact_discarded` | 切点消息 id 转 cut_anchor | 同名 | compact_stream |
| custom `harness_plan` / `harness_checkpoint` / `executor_todo_update` / `todo_status` | — | 同名 | stream_custom_frames |
| custom `harness_summary` | 没带 event_id 时补一个 | 同名 | stream_custom_frames |
| custom `task_graph_op` / `skill_runtime_state` | — | 同名 | stream_custom_frames |
| custom `llm_attempt_retract` | 节点是 agent 且请求带 retractable_text | `token_retract`（scope=attempt） | `stream_event_policy.attempt_retract_frame` |
| custom `llm_retry` / `recoverable_model_failure` / `model_failover` / `network_wait` / `network_restored` | 子树里改名 | 同名；子树加 `worker_` 前缀 | `PASSTHROUGH_CUSTOM_EVENTS` / `WORKER_SCOPED_CUSTOM_EVENTS` |
| custom `user_steer_applied` / `midround_delivery_applied` / `skill_result_withheld` / `mcp_tool_started` / `mcp_tool_finished` / `mcp_tool_progress` / `mcp_approval_released` | — | 同名 | `PASSTHROUGH_CUSTOM_EVENTS` |
| custom `skill_script_sandbox_preparing` | — | `status` | `PASSTHROUGH_CUSTOM_EVENTS` |
| custom `plugin_guard_final` | 插件门控放行的最终答案 | `token`（node=agent）；带 retractable_text 时先撤回再发，否则替换门控缓冲 | stream_routes |
| 其余 custom | — | 不出帧 | — |

`skills_used`、`done`、`error` 以及流末补发的 `file_output` 由流层在收尾时直接发出，不对应内部事件。

### 2.3 `sidecar_ready`

- **来源**：宿主 `src-tauri/src/state/mod.rs::AppState::initialize`
- **发送方式**：`app_handle.emit("sidecar_ready", { port })`
- **作用域**：广播到所有窗口
- **典型监听方**：前端 `src/app/shell/AppShell.tsx`（trace 日志 + sidecar lifecycle 状态机观测；与 `apiClient.initialize` 的 `serverReady` 是**并行信号**）
- **Ready 契约**（权威定义）：满足以下全部条件时、且仅当满足时 emit：
  1. `SidecarManager::start` 成功返回 `generation`（进程 spawn + 私有管道 `hello` → `ready` 握手完成；0.4.7 起 sidecar 不再监听端口）；
  2. `/api/v1/settings/scope` 返回 **2xx**（由 `push_scope_to_sidecar` 的 `error_for_status()` 保证——非 2xx 会走 `sidecar_failed`）。

  `/api/v1/skills/reload` 与 `pull_sidecar_skills_to_json` 属**降级项**：失败只 warning，不阻塞 `sidecar_ready`。若前端依赖技能集合请单独监听 `EVENT.UI.SKILLS_CHANGED`，**不要**把 skills 可用性和 sidecar 生命周期耦合。

  Skill 停用名单推送（`PUT /api/v1/skills/enabled-state`，`mode=replace`，名单取自 `user.db` 的 `skill_registry.enabled = 0`）同属降级项：在 scope 推送之后、首轮 reload 之前、`sidecar_ready` 之前执行，失败重试 3 次（200 ms 起指数退避）后只 warning。宿主主动 reload（`reload_sidecar_skills`）前也会先推一次。

  注意 `Ready` 只保证"曾经推成功过一次"。scope 会在启动之外被重推（用户配置保存、工作区切换、以及 `sidecar_json_request` 命中 `SCOPE_NOT_PUSHED` 时的自愈补推，见 `docs/architecture.md §8.5.1`），这些重推**不改变**生命周期状态、不重发本事件。

**当前 payload 事实**：

```ts
interface SidecarReadyEvent {
  generation: number; // sidecar 代际号：每次启动 / 重启 +1，宿主请求按它钉在某一代管道上
  // 目标字段（当前未发）：
  // version?: string;
  // pid?: number;
}
```

**冷启动保证**：

Tauri 的 `emit` 是瞬时事件。宿主可能在前端完成 `listen` 注册之前就发出
`sidecar_ready`，此时单纯监听会永远拿不到。正确用法是：

1. 先 `listen(EVENT.HOST.SIDECAR_READY)` / `listen(EVENT.HOST.SIDECAR_FAILED)`；
2. listen 注册完毕后**立即** `invokeCommand(CMD.SIDECAR_LIFECYCLE_STATE)` 补读快照；
3. 将事件流与快照合并为一个来源消费。

命令返回形状见 §5.1 `sidecar_lifecycle_state`，与本事件 / `sidecar_failed` 信息同源。

说明：

- `version` / `pid` 属目标态字段，待后续 sidecar 生命周期完善时补；
- 名称常量真相源：宿主 `src-tauri/src/ipc/constants.rs::events::SIDECAR_READY`，前端
  `src/platform/events.ts::EVENT.HOST.SIDECAR_READY`。

### 2.4 `sidecar_failed`

- **来源**：宿主 `src-tauri/src/state/mod.rs::AppState::initialize`
- **发送方式**：`app_handle.emit("sidecar_failed", { code, message, retryable })`
- **作用域**：广播到所有窗口
- **典型监听方**：前端 `src/app/shell/AppShell.tsx`（trace 日志 + sidecar lifecycle 状态机观测；降级 UI / 自动重试登记为 UI 切片债务）
- **触发时机**：以下任一（互斥，只会 emit 一次）：
  1. `SidecarManager::start` 返回 `Err`（spawn 失败、握手前管道断开、`hello` / `ready` 超时等）→ `code = "SIDECAR_START_FAILED"`；
  2. `SidecarManager::start` 成功但 `push_scope_to_sidecar` 失败（包括 transport 失败 **和** 非 2xx 响应）→ `code = "SIDECAR_POST_INIT_FAILED"`。

  `/api/v1/skills/reload` / `pull_sidecar_skills_to_json` 失败**不触发**本事件（它们属 Ready 契约外的降级项）。

**当前 payload 事实**：

```ts
interface SidecarFailedEvent {
  code: string; // "SIDECAR_START_FAILED" | "SIDECAR_POST_INIT_FAILED"
  message: string; // 来自 SidecarManager::start / push_scope_to_sidecar 的字符串错误
  retryable: boolean; // 当前固定为 true
}
```

**冷启动保证**同 §2.3：listen 注册后应通过 `sidecar_lifecycle_state` 命令补读快照。

说明：

- 字段与 `commands/error.rs::SerializableError` 对齐；
- `code` 当前只有两个值；待 `SidecarManager` 错误结构化后再细分 `SIDECAR_SPAWN_FAILED` / `SIDECAR_HELLO_TIMEOUT` / `SIDECAR_READY_TIMEOUT` / `SIDECAR_STARTUP_PIPE_CLOSED` / `SIDECAR_SCOPE_PUSH_FAILED` 等（码表见 `docs/error-codes.md` §103）；
- 名称常量真相源同 §2.3。

#### 2.4.1 `sidecar_restarting`（0.4.7 管道 4c）

- **来源**：宿主 `src-tauri/src/state/sidecar_runtime/auto_restart.rs`（经 `state/lifecycle.rs::emit_sidecar_restarting`，先写快照再 emit）
- **发送方式**：`app_handle.emit("sidecar_restarting", { attempt })`；同时经 `sidecar::pipe::lifecycle::emit(LifecycleEvent::Restarting { attempt })` 通知宿主内部订阅方
- **触发时机**：已 `ready` 的那一代 sidecar 意外退出（崩溃、被外部结束），或被心跳判定卡死（宿主每 10 s 发 `ping`，连续 3 次没回 `pong` 就关管道、杀进程，日志码 `SIDECAR_UNRESPONSIVE`），且重启预算未用完。调试 sidecar（下断点）时，在 debug 构建给宿主设 `STABLEDGE_SIDECAR_HEARTBEAT_OFF=1` 可关掉心跳；正式包忽略这个变量。宿主主动停止（重启、切账号、退出）不算崩溃；启动、握手途中退出仍归启动重试。
- **心跳阈值与取舍**（12-11 维护者定）：
  - 约 30 秒（10 s × 3 次）没回 `pong` 判卡死，从 `ready` 之后才开始计。ready 之前的重型 import 和 warmup 由握手超时管，不算在内。
  - `pong` 故意在 sidecar 的事件循环上回，不另开线程回：事件循环卡住时，所有对话流和工具调用也都停了，心跳就是要测出这种情况。进程退出由 exit_watch 另外管。
  - 已知会在事件循环上长时间同步执行的，是技能注册表的首次构建和重载（要读完每个 Skill 的全部文件、算哈希）。现在扫描放在线程里（`python/app/skills/shared_async.py`），ready 后在后台预先建一次；对话流和技能路由先 `await` 它，再同步读。
  - sidecar 有事件循环看门狗（`python/app/ipc/pipe/loop_watchdog.py`）：循环卡住超过 5 s，就把事件循环线程的调用栈写进 sidecar 日志，之后每 10 s 再记一次，恢复时也记一条。被判卡死后，靠这些日志查卡在哪里。看门狗只写日志，不延长判定。
  - 「看门狗报忙时宿主延期判定」列为 0.4.8 候选，等日志攒到数据再定。
- **预算**：10 分钟滑动窗口内最多 3 次；第 n 次先等 n 秒再起。用完后不再发本事件，改发 `sidecar_failed { code: "SIDECAR_EXITED_UNEXPECTEDLY", retryable: true }`，等用户在失败页手动重试。
- **前端**：`useSidecarLifecycle` 置 `{ status: "restarting", attempt }`；`resolveShellView` 按就绪处理，主界面不卸载，只显示 `SidecarRestartingNotice` 小提示；重启成功后由 `sidecar_ready`（新代际号）复位。
- **在途对话流**：随管道断开按 `PIPE_PEER_GONE` 结束，不自动重放。

```ts
interface SidecarRestartingPayload {
  attempt: number; // 窗口内第几次自动重启，从 1 起
}
```

### 2.5 `browser_tab_navigated`

- **来源**：宿主 `src-tauri/src/commands/browser_tab/mod.rs::browser_tab_create`（子 WebView 的 `on_navigation` 回调）
- **发送方式**：`app.emit("browser_tab_navigated", { tab_id, url })`
- **作用域**：广播到所有窗口（前端按 `tab_id` 过滤）
- **典型监听方**：前端 `src/components/editor/BrowserTabBody.tsx`（活动浏览器标签），路由到 `editorStore.applyBrowserNavigation` 刷新 url/标签名/历史/favicon
- **触发时机**：内嵌浏览器标签**每次页面跳转**（初始加载、地址栏导航回显、站内点击链接、重定向）。子 WebView 不挂 Tauri IPC（§6 隔离），拿不到 `document.title`，故仅回传跳转后的 URL；标签名由前端从 URL 推导。

**当前 payload 事实**：

```ts
interface BrowserTabNavigatedEvent {
  tab_id: string; // 浏览器标签的 webview id（不含 "browser:" 前缀）
  url: string; // 跳转后的目标 URL（含 path/query）
}
```

说明：

- payload 真相源 `src-tauri/src/ipc/payloads.rs::BrowserTabNavigatedPayload`，经 codegen 生成 `src/generated/commands.ts::BrowserTabNavigatedPayload`；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TAB_NAVIGATED` ↔ 前端 `src/platform/events.ts::EVENT.HOST.BROWSER_TAB_NAVIGATED`；
- 当前仅活动标签的 `BrowserTabBody` 订阅，后台 hot 标签的自发跳转不追踪（已知取舍）。

### 2.6 `browser_tab_open_requested`

- **来源**：宿主 `src-tauri/src/commands/browser_tab/mod.rs::browser_tab_create`（子 WebView 的 `on_new_window` 回调）
- **发送方式**：`app.emit("browser_tab_open_requested", { tab_id, url })`
- **作用域**：广播到所有窗口（前端按 `tab_id` 过滤）
- **典型监听方**：前端 `src/components/editor/BrowserTabBody.tsx`（`tab_id` 对应的来源浏览器标签），调用 `editorStore.openBrowserTab({ url, forceNew: true, identityId })` 在编辑器内新建一个浏览器标签；`identityId` 取来源标签自己的身份，新标签与来源标签共用同一份 Cookie 存储（单点登录的登录态跟着走）。payload 不新增字段：监听方本身就是来源标签，身份从它自己的 `BrowserEditorTab.identityId` 取
- **触发时机**：页面内 `target="_blank"` 链接点击或 `window.open` 调用。宿主 `on_new_window` 返回 `NewWindowResponse::Deny` 阻止原生弹窗，改由前端开新标签——实现"超链接新标签打开"；普通同框架链接仍由子 WebView 原地跳转（"本标签转跳"），不经本事件。

**当前 payload 事实**：

```ts
interface BrowserTabOpenRequestedEvent {
  tab_id: string; // 发起请求的浏览器标签 webview id（不含 "browser:" 前缀）
  url: string; // 待在新标签打开的目标 URL
}
```

说明：

- payload 真相源 `src-tauri/src/ipc/payloads.rs::BrowserTabOpenRequestedPayload`，经 codegen 生成同名 TS 类型；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TAB_OPEN_REQUESTED` ↔ 前端 `EVENT.HOST.BROWSER_TAB_OPEN_REQUESTED`；
- 发出前宿主记下「来源标签 + 来源身份 + URL」（`browser_tab/nav_log.rs`），前端随后 `browser_tab_create` 新建标签时按 URL 认领，创建日志写出 `opener` / `opener_identity` / `identity_id`（认领不到记 `none`），只用于诊断。

### 2.7 `browser_tab_downloaded`

- **来源**：宿主 `src-tauri/src/commands/browser_tab/mod.rs::browser_tab_create`（子 WebView 的 `on_download` 回调）
- **发送方式**：`app.emit_to("main", "browser_tab_downloaded", { tab_id, path, file_name, success })`
- **作用域**：定向到主窗口（前端按 `tab_id` 过滤）
- **典型监听方**：前端 `src/components/editor/BrowserTabBody.tsx`（活动浏览器标签）。成功时调用 `workspaceStore.bumpFileTree()` 刷新项目文件树，并弹出瞬时「已保存到工作区」提示横幅。
- **触发时机**：内嵌浏览器标签发生以下任一下载结果时：
  - WebView 原生下载（`<a download>` / 服务端 `Content-Disposition: attachment` 等）完成。宿主 `on_download` 在 `Requested` 阶段把落点改写到当前工作区 `downloads/` 子目录，`Finished` 阶段回传本事件。
  - 注入脚本的页面内右键菜单「保存到工作区」触发宿主下载完成。该菜单覆盖 WebView2 原生右键「图片另存为」不触发 `on_download` 的场景；宿主带当前页面 URL 作为 `Referer` 下载目标图片/链接，再落到同一 `downloads/` 子目录。

**当前 payload 事实**：

```ts
interface BrowserTabDownloadedEvent {
  tab_id: string; // 发起下载的浏览器标签 webview id（不含 "browser:" 前缀）
  path: string; // 落盘绝对路径（解析失败回退默认目录时可能为空）
  file_name: string; // 最终文件名（含同名去重后缀）
  success: boolean; // 下载是否成功
}
```

说明：

- 落点策略与注入菜单兜底下载（工作区 `downloads/` 子目录 + 文件名清洗 + 同名去重 + `Referer` 下载）真相源 `src-tauri/src/commands/browser_download.rs`；
- payload 真相源 `src-tauri/src/ipc/payloads.rs::BrowserTabDownloadedPayload`，经 codegen 生成同名 TS 类型；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TAB_DOWNLOADED` ↔ 前端 `EVENT.HOST.BROWSER_TAB_DOWNLOADED`。

### 2.8 `browser_tab_title_changed`

- **来源**：宿主 `src-tauri/src/commands/browser_tab/mod.rs::browser_tab_create`（子 WebView 的 `on_document_title_changed` 回调）
- **发送方式**：`app.emit_to("main", "browser_tab_title_changed", { tab_id, title })`
- **作用域**：定向到主窗口（前端按 `tab_id` 过滤）
- **典型监听方**：前端 `src/components/editor/BrowserTabBody.tsx`（活动浏览器标签）。调用 `editorStore.applyBrowserTitle` 用页面真实 `document.title` 替换"按域名推断"的兜底标签名，并回填全局浏览历史中该 URL 的标题。
- **触发时机**：页面 `document.title` 变化时（含首屏加载完成、SPA 路由切换改 title）。注意该回调可能先于或晚于导航事件触发（Tauri 文档语义）；前端按"空标题忽略、相同标题去重"消费。

**当前 payload 事实**：

```ts
interface BrowserTabTitleChangedEvent {
  tab_id: string; // 浏览器标签 webview id（不含 "browser:" 前缀）
  title: string; // document.title 当前值（可能为空串，前端忽略空值）
}
```

说明：

- 子 WebView 不挂 Tauri IPC（§6 隔离），前端拿不到 `document.title`；导航回传（§2.5）只能按 URL 域名推断标签名，本事件补齐真实标题；
- payload 真相源 `src-tauri/src/ipc/payloads.rs::BrowserTabTitleChangedPayload`，经 codegen 生成同名 TS 类型；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TAB_TITLE_CHANGED` ↔ 前端 `EVENT.HOST.BROWSER_TAB_TITLE_CHANGED`。

### 2.9 `browser_tool_open_requested`

- **来源**：宿主 `src-tauri/src/agent_browser/service/mod.rs`（薄转发路由 `/secure/browser_tool/open` 或 `/secure/browser_tool/navigate` 调用服务层 `service::open`，由服务层 emit）
- **发送方式**：`app.emit_to("main", "browser_tool_open_requested", { thread_id, tab_id, url, activate })`
- **作用域**：定向到主窗口
- **典型监听方**：前端 `src/components/Layout/AppLayout.tsx`。收到后切回 chat 页面，取消编辑器面板隐藏，并调用 `editorStore.openBrowserTab({ url, uuid: tab_id, activate, forceNew: true })` 打开或复用同一 agent 浏览器标签。
- **治理说明**：sidecar 不得直接向前端发事件；浏览器工具意图必须先进入 Security Gateway，由 Host emit。

Payload：

```ts
type BrowserToolOpenRequestedPayload = {
  thread_id: string;
  tab_id: string;
  url: string;
  activate: boolean;
};
```

名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TOOL_OPEN_REQUESTED` ↔ 前端 `EVENT.HOST.BROWSER_TOOL_OPEN_REQUESTED`。

### 2.10 `browser_tool_close_requested`

- **来源**：宿主 `src-tauri/src/agent_browser/service/mod.rs`（薄转发路由 `/secure/browser_tool/close` 调用服务层 `service::close`，由服务层 emit）
- **发送方式**：`app.emit_to("main", "browser_tool_close_requested", { thread_id, tab_id })`
- **作用域**：定向到主窗口
- **典型监听方**：前端 `src/components/Layout/AppLayout.tsx`。收到后通过稳定 `tab_id` 关闭对应编辑区浏览器标签。

Payload：

```ts
type BrowserToolCloseRequestedPayload = {
  thread_id: string;
  tab_id: string;
};
```

名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TOOL_CLOSE_REQUESTED` ↔ 前端 `EVENT.HOST.BROWSER_TOOL_CLOSE_REQUESTED`。

### 2.11 `system_theme_changed`

- **来源**：宿主 `src-tauri/src/app_lifecycle/run_events.rs` 的 `on_window_event`（注册于 `Builder::on_window_event`），监听主窗口
  `tauri::WindowEvent::ThemeChanged`
- **发送方式**：`window.emit("system_theme_changed", "light" | "dark")`
- **作用域**：只对主窗口触发（工作流对话 / 资产面板 / 内嵌浏览器标签子窗口不参与）
- **触发时机**：OS 系统级明暗主题切换（Windows "设置→个性化→颜色" / macOS 外观），
  与 App 内"外观"设置项无关——该项若为"跟随系统"才据此联动
- **典型监听方**：`src/stores/themeStore.ts`（`isDark` 派生态的实时刷新）
- **配套查询命令**：`window_get_system_theme`（§5.2）——冷启动 / 用户切回"跟随
  系统"时需要一次性当前值，事件本身是瞬时的

Payload：

```ts
type SystemThemeChangedEvent = "light" | "dark";
```

**为什么不用 `matchMedia`**：见 `src-tauri/src/commands/window.rs::window_get_system_theme`
顶部注释——WebView 对 `prefers-color-scheme` 的实现完整度不一致，本事件与配套
命令改为直接读取 Tauri 对窗口句柄解析出的系统级主题。

名称常量真相源：`src-tauri/src/ipc/constants.rs::events::SYSTEM_THEME_CHANGED` ↔ 前端 `EVENT.HOST.SYSTEM_THEME_CHANGED`。

### 2.12 `browser_tab_login_form_detected`

- **来源**：宿主 `src-tauri/src/commands/browser_tab/mod.rs::browser_tab_create`（子 WebView 的 `on_new_window` 回调，消费注入脚本发出的 `stabledge-login-detect://tab?domain=...` 伪 scheme 请求，见 `src-tauri/src/commands/browser_login_detect.rs`）
- **发送方式**：`app.emit_to("main", "browser_tab_login_form_detected", { tab_id, domain })`
- **作用域**：定向到主窗口（前端按 `tab_id` 过滤）
- **典型监听方**：前端浏览器标签工具栏。收到后调用 `browser_credential_find_for_domain` 查询密码保管箱，有匹配账号则展示"使用已保存账号自动登录"提示条；用户点击后走 `browser_credential_autofill` 定向填充。
- **触发时机**：页面首次出现可见的 `input[type=password]` 时（含首屏 + `MutationObserver` 监听的 SPA 动态渲染），同一次页面加载内只上报一次。

**当前 payload 事实**：

```ts
interface BrowserTabLoginFormDetectedEvent {
  tab_id: string; // 浏览器标签 webview id（不含 "browser:" 前缀）
  domain: string; // 当前页面 hostname（不含 scheme/path/query）
}
```

说明：

- **V1 只做"检测 + 定向填充"**：本事件只携带域名，不从表单读取用户已输入的账号/密码；"记住新密码"仍需用户在密码保管箱页面手动录入，详见 `commands::browser_credential` 模块文档的设计取舍说明；
- payload 真相源 `src-tauri/src/ipc/payloads.rs::BrowserTabLoginFormDetectedPayload`，经 codegen 生成同名 TS 类型；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::BROWSER_TAB_LOGIN_FORM_DETECTED` ↔ 前端 `EVENT.HOST.BROWSER_TAB_LOGIN_FORM_DETECTED`。

### 2.13 `task_due`

- **来源**：宿主 `src-tauri/src/task_sched/scheduler.rs`（定时任务调度 tick loop）
- **发送方式**：`app.emit_to(EventTarget::webview_window(label), "task_due", TaskDuePayload { task_id, run_id, trigger, start_inputs })`；`trigger` 为 `schedule`（调度到期，`start_inputs` 为空表）或 `manual`（终端 `task.run` 在窗口开着时转交，带终端给的起始输入）
- **作用域**：单窗口（最近聚焦的工作区窗口；图引擎在前端，多窗口下只能有一个窗口执行）
- **典型监听方**：前端 `src/features/task/useTaskHostEvents.ts`（`AppShell` 级注册）。收到后加载任务定义，用通用 Flow 引擎执行节点图，执行完以同一 `run_id` 覆盖写终态 run 记录。
- **触发时机**：调度器 tick 判定某启用的定时任务到期，且通过 guard 检查（同 task 无活跃 run、全局并发未满、webview 存活）；或终端 `task.run` 时图形版开着窗口（`trigger: manual`，见 `src-tauri/src/task_sched/headless_due.rs::hand_manual`）。emit 前宿主已为本次触发落一条 `queued` run 记录。

**当前 payload 事实**：

```ts
interface TaskDueEvent {
  task_id: string; // 任务 id
  run_id: string; // 宿主预创建的 queued run 记录 id
  trigger: "schedule" | "manual"; // manual = 终端 task.run 转交给窗口
  start_inputs: Record<string, JsonValue>; // 起始输入；schedule 时为空表
}
```

前端 `useTaskHostEvents` 把 `trigger`、`start_inputs` 原样交给 `taskStore.handleTaskDue`，运行记录的 `trigger` 与宿主预建的 run 一致。

说明：

- 被 guard 拦截或错过超过一个周期的触发点**不发本事件**，改记 `skipped` run（可在运行记录里看到，设计 §5.4 / §7）；
- 若任务图包含 `image_gen` / `video_gen`，`task_due` 仍可按通用调度规则发出，但
  runner 会在启动前以 `MEDIA_BACKEND_NOT_CONFIGURED` 阻断并回写失败 run。
  当前节点不可执行，不会调用旧 VIDEO proxy、生成媒体文件或登记 artifact；
  `outputDir` 必须由用户预先选择已存在的绝对目录，未来成功结果仅登记
  metadata-only artifact。详见
  [`task/媒体生成节点接入说明.md`](./task/媒体生成节点接入说明.md)；
- payload 真相源 `src-tauri/src/ipc/payloads.rs::TaskDuePayload`；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::TASK_DUE` ↔ 前端 `EVENT.HOST.TASK_DUE`。

### 2.14 `task_run_changed`

- **来源**：宿主 `src-tauri/src/commands/task_storage/runs.rs`（`task_run_save` command 与 `task_sched` 调度器共用的写路径）
- **发送方式**：`app.emit("task_run_changed", TaskRunChangedPayload { task_id, run_id, status })`
- **作用域**：广播
- **典型监听方**：前端任务中心（`src/features/task/useTaskHostEvents.ts`），据此刷新任务列表徽标与运行记录列表。
- **触发时机**：任何 run 记录落盘之后（`queued` / `skipped` / 前端回写的终态记录）。

**当前 payload 事实**：

```ts
interface TaskRunChangedEvent {
  task_id: string;
  run_id: string;
  status: string; // TaskRunStatus 的 wire 值：queued/running/succeeded/failed/timeout/cancelled/skipped
}
```

说明：

- payload 真相源 `src-tauri/src/ipc/payloads.rs::TaskRunChangedPayload`；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::TASK_RUN_CHANGED` ↔ 前端 `EVENT.HOST.TASK_RUN_CHANGED`。

### 2.15 `plugin_workspace_action`

- **来源**：Host `PluginWorkspaceService`；Sidecar `plugin_workspace` Tool 只能经带 broker token 的 Security Gateway 请求。
- **发送方式**：`app.emit("plugin_workspace_action", payload)`。
- **作用域**：主窗口广播。插件作为布局树叶子可多块并存；`placement` 只决定开局锚点（旁开、不顶掉）。关闭时若带 `instance_id` / `plugin_id`+`workspace_id` 则关对应那块，否则关全部。
- **用途**：请求打开/关闭工作区，或向指定插件工作区投递 schema 校验后的 JSON 事件。

```ts
interface PluginWorkspaceActionEvent {
  action: "open" | "close" | "emit";
  plugin_id?: string;
  workspace_id?: string;
  placement?: "replace_files" | "replace_editor" | "replace_both";
  event?: string;
  payload?: unknown;
}
```

名称真相源：`src-tauri/src/ipc/constants.rs::events::PLUGIN_WORKSPACE_ACTION` ↔
前端 `EVENT.HOST.PLUGIN_WORKSPACE_ACTION`。该事件不携带 iframe session token、nonce、
prompt 或模型输出正文。

### 2.16 `desktop_notification_activated`

- **来源**：宿主 `src-tauri/src/commands/desktop_notification/`（Windows WinRT toast 的 `Activated` 回调，`windows_toast.rs`；macOS `mac-notification-sys` 阻塞式 `send()` 返回 Click / ActionButton，`macos.rs`，每条通知一个独立线程等待）
- **发送方式**：`window.emit("desktop_notification_activated", { target })`（只发给发出通知的窗口）
- **作用域**：单窗口（展示 `target` 对话的窗口：按对话所在项目找占用窗口，全局对话优先发起窗口；都找不到时用发起窗口，它已关闭则改发最近聚焦的工作区窗口）。多窗口重复上报的同一事件按 `dedupeKey` 只弹一次。
- **典型监听方**：`src/features/desktop-notification/useDesktopNotificationActivation.ts`（挂在 `AppLayout`），只处理 `kind=thread`：回到聊天页并 `switchThread` 到 `target.thread_id`；带 `target.segment_id` 时先 `useConversationFindStore.requestReveal(thread_id, segment_id)`，切过去后滚到该位置并高亮。`kind=conversation` 由 `src/features/collab/colleague-share/entry/useShareEntryEffects.ts` 处理：解析 `colleague:` 前缀后在通知快照里找这条转发的通知（优先未读），调 `openMessagePanelAt` 写定位请求，不标已读；前缀不认识或 key 为空时只记 warn。未知 kind 两个监听方都忽略。会话目标的归属窗口取发起窗口（不查 user.db），toast group 为 `conv:<id>`（id 为空时 `app`）。
- **触发时机**：用户点击了一条由 `desktop_notify` 发出、且请求里带 `target` 的系统通知（卡片本体或「查看」按钮；「关闭」按钮是系统 dismiss，不触发）。宿主先把目标窗口拉回前台（unminimize + show + set_focus）再 emit；没带 `target` 的通知只聚焦窗口，不发此事件。macOS 同样发：点卡片本体或「查看」触发，「关闭」与被系统收起不触发；payload 里的 `target` 是发送时序列化存下的原值，回调时原样发出。Windows / macOS 以外走 `tauri-plugin-notification`，拿不到点击回调，不会发。
- **通知分类**（请求字段 `kind`，前端常量 `DESKTOP_NOTIFY_KIND`）：`action_required`（工具审批、提问、方案确认）在 Windows 上是 `scenario="reminder"`，带「查看」「关闭」两个按钮，常驻到用户点掉；`info`（任务完成、专注回复、CI/CD 终态、调度任务完成、任务 notify 节点）是 `duration="long"`。每条 toast 的 tag = 卡片 id（`approval:<id>` / `question:<id>` / `plan:<thread>:<turn>`，未传时取 `dedupeKey`，超 64 UTF-16 截断并拼哈希），group = 对话 id（无对话为 `app`）。
- **本轮合成通知**（0.4.5 §二十五 25-1，`src/features/desktop-notification/turnSummaryNotifications.ts`）：一轮里的产物不再逐件弹通知，只按产物 id 计数；方案确认（`await_user_confirm`）先挂起。流正常 `done` 时合成**一条**（仍是 `backgroundOnly`，对话窗口在前台时不弹），正文如「2 个产物，1 项待确认」，计数为 0 的字样不出现：有待确认时为 `action_required`、tag `turn:<streamId|turnId>`、`segment_id = plan:<plan_id>`，不等后台子代理空闲，但同样先经 1.5 秒晚到产物窗口，其名下待确认全部在应用内处理后按该 tag 撤回；没有待确认时为 `info`，`segment_id` 为本轮最后一段回复。专注模式正文为「回复摘要 · 计数」，「无需处理」但有待确认时仍发。流出错 / 被中止时不报产物数，挂起的方案确认按原 tag `plan:<thread>:<turn>` 单独补弹。审批与提问仍单独即时弹。正常 done 后先开 1.5 秒窗口（`COMPLETION_ARTIFACT_WINDOW_MS`）收晚到产物，窗口内再次 done 重新计时、只发一条；合成通知已发、窗口已过且对话不在跑时到达的产物单独发出（`info`，`background_only`，dedupeKey `artifact:<id>`）；出错时已开的窗口立即发出，中止时作废。
- **撤回**：卡片在应用内处理后（`submitToolApproval` / `submitQuestionAnswer` / `executePlan` / `convertPlanToTodo`），前端调命令 `desktop_notify_retract { tag, target }`，宿主 `ToastNotificationHistory.Remove(tag, group, aumid)`；macOS 按同一 tag / group 在宿主登记表（`mac_registry.rs`）里取出该条的标题正文与发送位次，在 `NSUserNotificationCenter.deliveredNotifications` 里按内容 + 投递先后找到并 `removeDeliveredNotification`（库生成的 identifier 拿不到）。通知已不在或其它平台返回 `false`。macOS 的常驻靠 `src-tauri/Info.plist` 的 `NSUserNotificationAlertStyle = alert`（应用级默认值，信息类通知也会常驻）；前端在本次运行首次发出待处理通知时用系统提醒栏提示一次设置路径（`features/desktop-notification/macAlertGuide.ts`）。

**当前 payload 事实**：

```ts
interface DesktopNotificationActivatedEvent {
  // DesktopNotifyTarget，tag 为 kind
  target:
    | {
        kind: "thread";
        thread_id: string;
        // 可选定位锚点：对话段 id，或方案卡 `plan:<plan_id>`；不参与 toast tag/group。
        // 宿主侧 `#[serde(default, skip_serializing_if)]`，旧调用方不传、旧监听方忽略均兼容。
        segment_id?: string;
      }
    | {
        // 消息面板里的会话（0.4.5 F2，总方案 9.2 统一 target）。id 带来源前缀，
        // 同事转发为 `colleague:<share_uuid>`（前端 entry/conversationId.ts）；宿主只当不透明字符串。
        kind: "conversation";
        id: string;
      };
}
```

说明：

- `target` / `kind` 类型真相源 `src-tauri/src/commands/desktop_notification/mod.rs::DesktopNotifyTarget` / `DesktopNotifyKind`（specta 生成到 `src/generated/commands.ts`）；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::DESKTOP_NOTIFICATION_ACTIVATED` ↔ 前端 `EVENT.HOST.DESKTOP_NOTIFICATION_ACTIVATED`。

### 2.17 `account_scope_changed`

- **来源**：宿主 `src-tauri/src/commands/auth.rs`（`auth_apply_active_identity` / `auth_clear_active_identity`）
- **发送方式**：`app.emit("account_scope_changed", { source_window, revision })`
- **作用域**：广播（所有窗口）
- **典型监听方**：`src/features/multi-window/useAccountScopeFollow.ts`（挂在 `App`），`source_window` 不是自己的窗口就整页重载。
- **触发时机**：某个窗口登录 / 退出 / 切换账号，宿主作用域真的变了（`changed == true`）。身份未变的重复调用（每个窗口启动时都会调一次）不冻结、不递增版本号、不发此事件。

**当前 payload 事实**：

```ts
interface AccountScopeChangedEvent {
  source_window: string; // 发起切换的窗口 label（`main` / `workspace-*`）
  revision: number; // 切换后的 account_scope_revision
}
```

说明：

- 其它窗口持有旧账号的前端状态与作用域令牌（令牌已因版本号变化失效），只能重载后重新启动流程；
- 宿主同时清空各窗口登记的当前项目与打开着的对话（`commands::window_threads::clear_window_registries`，随后广播 `window_thread_owners_changed`），重载后的窗口重新登记；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::ACCOUNT_SCOPE_CHANGED` ↔ 前端 `EVENT.HOST.ACCOUNT_SCOPE_CHANGED`。

### 2.18 `window_thread_owners_changed` / `window_focus_thread` / `workspace_order_changed`

项目不互斥，一个对话同一时间只在一个窗口里打开（出现在该窗口任一分栏的标签里；设计见 `docs/多窗口与岛独立窗口方案.md` §3.2）。

- **来源**：宿主 `src-tauri/src/commands/window_threads.rs`（窗口销毁经 `window_workspace.rs::on_window_destroyed`）
- **`window_thread_owners_changed`**：`app.emit(...)` 广播。登记变化后发出：`window_threads_sync` 改了登记、
  `thread_open_in_new_window` 登记新窗口（建窗口失败回滚时再发一次）、窗口销毁、账号作用域切换清空、
  `thread_focus_owner_window` 发现登记的窗口已不在。payload 是全量（含各窗口自己），各窗口过滤掉自己的
  label 后整表替换缓存。
- **`window_focus_thread`**：`emit_to(webview_window(owner))`，只发给打开着该对话的窗口，前端用
  `listenHostEventInWindow` 收。由 `thread_focus_owner_window` 触发，宿主已先把目标窗口拉到前台；目标窗口
  按 `THREAD_SWITCH_REASON.WINDOW_HANDOFF` 切到该对话（标签已开就聚焦所在分栏）。
- **前端监听**：`src/features/multi-window/useWindowThreadOwners.ts`（挂在 AppShell）。

```ts
interface WindowThreadOwnersChangedEvent {
  owners: { thread_id: string; window_label: string }[]; // WindowThreadOwner
}
interface WindowFocusThreadEvent {
  thread_id: string;
}
```

- **下线（0.4.7，项目不再互斥，改为对话归窗口）**：`window_workspace_claims_changed`（原为项目占用变化广播，无
  payload）、`window_open_thread`（原为 `window_handoff_thread` 把打开对话交给占用项目的窗口，payload
  `{ thread_id: string | null, workspace_uuid: string }`）。宿主已不再发出，常量已从 `ipc/constants.rs` 删除。

- **`workspace_order_changed`**：含义是「项目清单变了（顺序、改名、置顶、删除、联调组成员……），各窗口重拉」。
  `crate::host::emit(...)` 广播，无 payload；各窗口（含发起窗口）据此重拉 `workspace_get_state`（`useWorkspaceOrderSync.ts`），
  保证多窗口项目清单一致。图形版、终端桥、手机随行调同一份主体，从哪一端改都会发。发送点（都在写库成功后，
  经 `workspace_core::list_changed` / `broadcast`）：
  - `workspace_core/manage.rs`：`set_order`（侧栏排序）、`rename`（改名）、`set_pinned`（置顶 / 取消置顶）；
  - `workspace_core/composite.rs`：`create`（新建联调组）、`replace_members`（改成员）；
  - `workspace_core/remote_register.rs::register`（登记 SSH 远程项目）；
  - `commands/workspace_host.rs`：`delete_in_scope`（删项目，记录删掉后）、`convert_in_scope`（本地项目转联调组）。
  归档 / 恢复与重定位不发它，各有 §2.63 `workspace_archive_changed`、§2.64 `workspace_relocated`。
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::{WINDOW_THREAD_OWNERS_CHANGED, WINDOW_FOCUS_THREAD, WORKSPACE_ORDER_CHANGED}`。

### 2.19 `focus_change` / `focus_watch_stopped` / `focus_terminal_trigger` / `focus_remote_inbound` / `focus_file_event`

专注模式锁定一扇应用窗口或一块显示器后，宿主每秒取一帧、按 16 像素见方的格子比平均亮度，
判定画面是否真的变了（设计见 `src-tauri/src/focus/change.rs` 模块注释）。没变化不发事件，也不经过模型。

- **来源**：宿主 `src-tauri/src/focus/watch.rs`（`focus_watch_start` 拉起的盯梢循环）
- **发送方式**：`app.emit(...)` 全窗口广播，前端按 `watch_id` 认领自己开的盯梢。
- **前端监听**：`src/features/focus/useFocusHostEvents.ts`（AppShell 挂一次）→ `focusStore`。
- **`focus_change`**：变化停稳两帧才发；画面一直在动（滚动日志）时攒够 10 帧强制发一次（`forced: true`）。
  光标闪烁、跳秒这类不超过两格的变化不发。
  `focus_watch_start` 带了 `regions`（裁切框与蒙版，见 `src-tauri/src/focus/region.rs`）时只比较
  裁切框内、蒙版以外的部分，`region` 也是裁切后画面内的坐标。
- **`focus_watch_stopped`**：盯梢结束。`reason` 为 `requested`（`focus_watch_stop` 叫停）、`target_gone`
  （窗口关闭、显示器拔掉）或 `capture_failed`（连续 10 次取帧失败）。窗口最小化不会停，还原后自动继续。

```ts
interface FocusChangePayload {
  watch_id: string;
  target: { kind: "window"; hwnd: number } | { kind: "display"; index: number };
  region: { x: number; y: number; width: number; height: number }; // 裁切后画面内的像素坐标
  changed_cells: number;
  total_cells: number;
  forced: boolean;
}

interface FocusWatchStoppedPayload {
  watch_id: string;
  reason: "requested" | "target_gone" | "capture_failed";
  message: string; // 给人看的原因；被叫停时为空
}
```

- **`focus_terminal_trigger`**：专注盯的应用内终端出事了（`src-tauri/src/focus/terminal_watch.rs`，
  `focus_terminal_watch_start` 拉起）。每秒取一次新增输出：命中报错关键词（不分大小写、整词，
  驼峰分界也算词头，跳过提示符所在的回显行与含忽略词的行）或命令以非 0 退出码结束（本地 PowerShell / Bash 带命令结束标记，
  Agent 自己开的本地 CMD 见 §4.1）
  时发，同一终端至少隔 1 秒；同一秒里两者都有时报退出码。终端结束时发 `focus_watch_stopped`
  （`reason: "target_gone"`），叫停也走 `focus_watch_stop`。前端由 `focusTerminalStore` 按 `watch_id` 认领。

```ts
interface FocusTerminalTriggerPayload {
  watch_id: string;
  shell_id: string;
  reason: "keyword" | "exit_code";
  keyword: string | null; // 命中的关键词（按用户填写的原样）
  exit_code: number | null;
  // 退出码触发时这个码从哪来（取值同 §4.1 的 code_source）；关键词触发为 null。
  // "collapsed" = PowerShell 只知道失败、码折成 1：照常触发，前端文案改用 focus.terminal.hitExitCodeCollapsed。
  // 老记录没有这个字段，按普通退出码显示。
  code_source: "process" | "shell_integration" | "collapsed" | "unavailable" | null;
  line: string; // 命中的那一行（已截断、已脱敏，远程投送会推到手机）；退出码触发时为空
}
```

- **`focus_remote_inbound`**：专注对话绑了远程投送（`focus_remote_bind`）时，那个渠道会话里
  「认的发送人」发来一条消息（`src-tauri/src/channel/focus_relay.rs`，在 `channel/runner.rs`
  入站过了放行与去重之后拦下）。名单外发送人的消息直接丢掉，两种情况都不再跑普通远程对话；
  附件不进专注对话，只报个数。前端由 `focusRemoteRelay` 按 `thread_key` 认领：`!状态` /
  `!结束专注` / `!确认 <码>` / `!拒绝 <码>` 就地处理，其余排进专注对话。

```ts
interface FocusRemoteInboundPayload {
  thread_key: string; // 绑定时给的对话键（草稿对话是草稿键，首发并入后换绑）
  sender_id: string;
  sender_name: string | null; // 钉钉 / Telegram 有昵称，其余为 null
  text: string;
  attachments: number;
}
```

- **`focus_file_event`**：专注盯的日志文件（`src-tauri/src/focus/file_watch.rs`，`focus_file_watch_start`
  拉起；本机文件每秒按路径重开读新增，SSH 远端文件在已有连接上跑 `tail -n 0 -F`）。判定规则与终端
  相同（关键词 + 忽略行，见 `focus/log_scan.rs`），但为每秒数百行的日志做了三件事：命中那一刻就截
  前后各 20 行（后文不够时最多等 3 秒）；同一类报错（去掉带数字的词后相同）5 分钟内再出现只累加
  次数（`repeat`），安静 5 分钟后再出现才重新报；每个文件每秒最多处理 2 MB，超出跳到最新处并计入
  `skipped_bytes`。文件暂时不在、SSH 断线只报 `status`（断线每 10 秒重连，断开期间的行不补）；
  叫停走 `focus_watch_stop` 与 `focus_watch_stopped`，远端 tail 自己退出时 `reason: "target_gone"`。
  前端由 `focusFileStore` 按 `watch_id` 认领，`hit` 攒进专注轮次，`repeat` / `status` 只更新显示。

```ts
type FocusFileEventPayload =
  | { kind: "hit"; watch_id: string; class_id: number; keyword: string; line: string; excerpt: string } // 已脱敏
  | { kind: "repeat"; watch_id: string; class_id: number; count: number } // 报出后累计次数
  | {
      kind: "status";
      watch_id: string;
      state: "live" | "waiting" | "disconnected";
      lines_per_sec: number; // 状态变化时立即发，平时每 5 秒一次
      skipped_bytes: number;
      message: string;
    };
```

- 类型真相源：`src-tauri/src/focus/watch.rs`、`src-tauri/src/focus/terminal_watch.rs`、
  `src-tauri/src/focus/file_watch.rs`、`src-tauri/src/channel/focus_relay.rs`（specta 生成到
  `src/generated/commands.ts`）；
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::{FOCUS_CHANGE, FOCUS_WATCH_STOPPED, FOCUS_TERMINAL_TRIGGER, FOCUS_REMOTE_INBOUND, FOCUS_FILE_EVENT}`。

#### 终端版专注的选择小窗（`focus_pick_*` 命令，不发事件）

终端版的终端在 TUI 里选；屏幕和窗口由宿主弹一个临时小窗来选（`src-tauri/src/focus/pick_window.rs`，
调用方是 `tui_bridge` 的专注 runner）。小窗复用图形版的 `FocusPickerModal`（只开显示器与窗口两类）和
`FocusRegionModal`，前端入口 `src/features/focus/pickWindow/FocusPickWindowShell.tsx`。

- **窗口**：label `focus-picker-<pick_id>`（`ipc::constants::windows::FOCUS_PICKER_WINDOW_PREFIX`，不进 codegen，
  前端同值常量在 `src/platform/focusPickWindow.ts`）。带标题栏的普通不透明窗口、置顶、隐藏建窗；前端握手后宿主才显示，
  8 秒没握手也兜底显示。同一时间只允许一个选择。
- **权限**：没有 capability。`plugin/window/guard.rs` 只放行 `FOCUS_PICKER_WINDOW_COMMANDS`（`focus_list_targets`、
  `focus_capabilities`（只读，列不出画面时问能不能盯）、`focus_preview`、三条 `focus_pick_*`、主题 / 语言 / 偏好只读与日志）；三条 `focus_pick_*` 另按调用方 label 核对
  `pick_id`（`FOCUS_PICK_FORBIDDEN`）。关窗和改标题都由宿主做，小窗不需要窗口权限。
- **流程**：
  1. 挂载后调 `focus_pick_bootstrap {pickId, title}`：`title` 是小窗按界面语言渲染好的窗口标题；返回
     `{initial: {targets, regions} | null, exclude_pids, exclude_hwnds}`，宿主随即显示窗口。
  2. 选择器里不出现属于 `exclude_pids` 进程、或句柄在 `exclude_hwnds` 里的窗口（终端版自己的窗口，见 §7A
     「自激排除」）。点确定：一个都没选就直接交空选择；否则进下一步
     逐个设屏蔽与裁切，再确定。
  3. `focus_pick_submit {pickId, targets: PickedTarget[], regions}`：宿主按 `target` 重算 `key`、去重、丢掉排除的窗口（按进程或句柄）、
     按当前窗口状态重填 `minimized`、清洗 `label`、只留选中目标的合法区域（`pick_window/normalize.rs`），交给等着的
     runner 后关窗。返回 `false` = 这次选择已经结束。
  4. `focus_pick_cancel {pickId}`（Esc / 取消）、用户关窗、10 分钟超时都按取消（超时报 `Timeout`）结束。
- **`PickedTarget`**：`{key, target, label, minimized}`。`label` 由小窗按界面语言渲染（`chat:focus.pickWindow.displayLabel` /
  `windowLabel`），宿主不写给用户看的文字。`PickError` 给 `message_key`（`tui:focus.pick.unavailable|busy|timeout`，
  超时带 `minutes`），由桥按客户端语言渲染。
- 错误码：`FOCUS_PICK_NOT_FOUND`（选择已结束）、`FOCUS_PICK_FORBIDDEN`、`FOCUS_PICK_INVALID`（超过 64 个目标或区域不合法）、
  `FOCUS_PICK_FAILED`。

### 2.20 `app_open_requested`（0.4.6 由 `plugin_package_open_requested` 泛化）

- **来源**：宿主 `src-tauri/src/commands/file_open.rs`：`forward_files`（单实例插件回调经 `src-tauri/src/launch_args::forward_second_instance` 分类参数后调用）与 `request_open`（Skill 网关 `/secure/theme/open_preview`）
- **发送方式**：`app.emit_to(label, "app_open_requested", OpenRequest)`，每条新入队的请求发一次；队列里已有的同一请求不重发
- **作用域**：单窗口（最近聚焦的工作区窗口）；没有工作区窗口时不发，请求留在队列里等冷启动取
- **典型监听方**：
  - `kind: "plugin"`：`src/features/plugin-file-open/usePluginFileOpen.ts`（挂在 `AppShell`）调 `app_take_open_requests({ kind: "plugin" })` 取路径入队；`PluginFileInstallHost`（挂在工作区根）在当前页面直接弹插件安装审阅框，不切页。
  - `kind: "theme"`：主题导入入口（P4）调 `app_take_open_requests({ kind: "theme" })`，弹主题导入确认弹窗；导入与应用只由用户在弹窗里点。接入前主题请求留在宿主队列里（队列上限 8 条，满了丢最早的）。
- **触发时机**：应用已在运行时，用户在资源管理器里双击了 `.seplugin` / `.sdt`（安装包注册的文件关联；内部版不注册 `.sdt`），或 Skill 请求预览主题。冷启动不发此事件：前端挂载时主动调 `app_take_open_requests`，宿主那时才读本进程启动参数。

```ts
// 真相源 src-tauri/src/commands/file_open.rs，specta 生成到 src/generated/commands.ts
interface OpenRequest {
  kind: "plugin" | "theme"; // 按扩展名（不区分大小写）分类
  path: string; // 本机绝对路径
}
```

- payload 只用来判断「是不是我这一类」；请求仍经 `app_take_open_requests` 取，取一次清一次（给了 `kind` 只取这一类，其余留着），多窗口不会重复处理。
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::APP_OPEN_REQUESTED` ↔ 生成的 `HOST_EVENT.APP_OPEN_REQUESTED`。前端只经 `src/platform/listen.ts::listenAppOpenRequestedInWindow` 订阅（同 `listenPluginLifecycleEvent` 的专用入口写法），不进 `EVENT.HOST` / `HostEventPayloadMap`。改名后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.21 `thread_forked`

- **来源**：宿主 `src-tauri/src/commands/storage/thread_fork.rs::notify_forked`，由 `thread_fork`（会话 Fork）
  与 `thread_promote_subagent`（子执行线转成正式对话）在新对话落库后调用
- **发送方式**：`app.emit("thread_forked", payload)`
- **作用域**：全窗口广播
- **典型监听方**：`src/components/Layout/useThreadForkedSync.ts`（挂在 `AppLayout`），收到后重拉对话列表；
  `src/features/thread-worktree/useThreadWorktreeSync.ts` 收到后重拉对话工作树列表（别的窗口可能分叉进了工作树）
- **触发时机**：新对话的 thread 行、segment 与附件都已写入之后。发起窗口已自己插入并打开新对话，事件只为
  让其它窗口的侧栏出现它；失败或回滚时不发。

**当前 payload 事实**：

```json
{ "thread_id": "thread-1761180000000", "parent_thread_id": "thread-1761100000000" }
```

`parent_thread_id` 是 `forked_from.thread_id`：会话 Fork 时是被分叉的对话，子执行线转对话时是派出该子代理的主对话。

- 类型：`src/platform/events.ts::ThreadForkedEvent`；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_FORKED` ↔ 生成的 `HOST_EVENT.THREAD_FORKED`。

### 2.22 `git_repo_changed`

- **来源**：宿主 `src-tauri/src/commands/git_core/mod.rs::emit_repo_changed`，由各 Git 写操作的共用主体
  （`commands/git_core/`、`commands/git_parallel_core.rs`，图形版命令与终端版桥 `git.*` 都调这一份）在操作结束后调用：
  - 切换 / 恢复暂存 / fetch / pull（switch、stash、fetch、pull），对应图形版 `git_write.rs` 的同名命令
  - 提交、推送、身份、远端（commit、push、identity、remote），对应 `git_publish.rs`
  - 合并 / 中止合并 / 标记已解决 / 删除暂存（merge、resolve、stash），对应 `git_merge.rs`
  - `git_ensure_repo` 新建仓库时（init），对应 `git.rs`
  - 打开 / 关闭分支工作树（worktree），对应 `git_parallel.rs`
- **发送方式**：`crate::host::emit("git_repo_changed", payload)`（经宿主上下文；图形版下即 `app.emit`，纯终端宿主下进宿主事件总线，
  由终端版桥转成 `git.repo_changed`，见 §7A.3）
- **作用域**：全窗口广播
- **典型监听方**：Git 状态栏（`src/features/git-actions/`），收到后若 `root` 与本窗口当前仓库一致则重拉
  `git_status`，刷新分支、领先/落后、冲突与进行中操作。
- **触发时机**：写操作结束后，**成功、失败、产生冲突都会发**——失败时仓库也可能已部分变化（如 merge 停在冲突、
  push 部分地址成功），统一让各窗口重读真实状态，不依赖调用方回传结果。

**当前 payload 事实**：

```json
{ "root": "D:/projects/demo", "reason": "commit" }
```

- `root`：写命令入参里的仓库根路径，原样回传；监听方按自己的仓库根比较后决定是否刷新。
- `reason`：触发原因，取值来自 `src-tauri/src/git_ops/push_constants.rs::REASON_*`：
  `switch` / `stash` / `fetch` / `pull` / `commit` / `push` / `merge` / `resolve` / `remote` / `identity` / `init` / `worktree`。
  仅用于日志与按需优化，监听方不应依赖它跳过刷新。
- 类型：生成的 `GitRepoChangedPayload`（源头 `src-tauri/src/ipc/payloads.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::GIT_REPO_CHANGED` ↔ 生成的 `HOST_EVENT.GIT_REPO_CHANGED`。

### 2.23 `cicd_run_updated`

- **来源**：宿主 CI/CD 跟踪器 `src-tauri/src/cicd/tracker.rs`（启动时由 `state/initialize.rs` 拉起，后台任务）。
  跟踪项来自 `cicd_track_push`（推送后）、`cicd_dispatch`（手动运行）、`cicd_run_op`（取消 / 重跑 / 运行手动任务），
  持久化在 `<user_root>/cicd/tracked_runs.json`，应用重启后继续跟踪。
- **发送方式**：`app.emit("cicd_run_updated", payload)`
- **作用域**：全窗口广播
- **典型监听方**：`src/features/cicd/`：按 `repoRoot` 匹配本窗口仓库后刷新状态栏 CI/CD 徽标、已打开的运行详情标签页；
  `run.state` 进入终态时发桌面通知（`dedupeKey = cicd:<runId>:<state>`，宿主跨窗口去重）。
- **触发时机**：有活跃跟踪项时每 15 秒轮询一次平台；某个运行**首次出现或状态变化**时发一次；
  推送后 120 秒内平台没有创建任何运行时发一次 `run: null`（「推送没有触发 CI」），随后删除该跟踪项。
  单个跟踪项最长跟踪 6 小时；没有活跃跟踪项时跟踪器休眠，不轮询。

**当前 payload 事实**：

```json
{
  "repoRoot": "D:/projects/demo",
  "origin": "push",
  "threadId": null,
  "commit": "3f2c1a9…",
  "previous": "running",
  "run": { "id": "123", "number": 42, "name": "CI", "configPath": ".github/workflows/ci.yml",
           "branch": "main", "commit": "3f2c1a9…", "event": "push", "state": "failed",
           "webUrl": "https://github.com/o/r/actions/runs/123", "createdAt": "…", "updatedAt": "…", "attempt": 1 }
}
```

- `origin`：`push` / `manual` / `agent`；`agent` 时 `threadId` 是触发运行的对话。
- `previous`：该运行上一次已知状态；新出现时为 `null`。
- `run.state`：`queued` / `running` / `manual` / `success` / `failed` / `canceled` / `skipped`（各平台映射见 `cicd/normalize.rs`）。
- payload 不含令牌、日志内容或平台原始响应。
- 类型：生成的 `CicdRunUpdate`（源头 `src-tauri/src/cicd/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::CICD_RUN_UPDATED` ↔ 生成的 `HOST_EVENT.CICD_RUN_UPDATED`。

### 2.24 `cicd_download_progress`

- **来源**：宿主命令 `src-tauri/src/commands/cicd.rs::cicd_artifact_download`。
- **发送方式**：`window.emit_to(window.label(), "cicd_download_progress", payload)`
- **作用域**：只发给发起下载的窗口
- **典型监听方**：运行详情标签页的产物列表，按 `artifactId` 显示进度，完成后提供「在文件夹中显示」。
- **触发时机**：下载过程中每收到约 512 KB 发一次（`cicd/constants.rs::PROGRESS_STEP_BYTES`），
  解压完成后再发一次 `done: true`（带本地目录 `path`）。

**当前 payload 事实**：

```json
{ "artifactId": "987", "receivedBytes": 1048576, "totalBytes": 5242880, "path": null, "done": false }
```

- `totalBytes`：平台未给出大小时为 `null`。最后一条 `done: true` 只表示完成，`receivedBytes` 为 0、`totalBytes` 为 `null`，不要用它更新进度条。
- `path`：完成后为 `<下载目录>/StablEdge/cicd/<仓库>/<运行号>/<产物名>/`，未完成时为 `null`。
- 类型：生成的 `CicdDownloadProgress`（源头 `src-tauri/src/cicd/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::CICD_DOWNLOAD_PROGRESS` ↔ 生成的 `HOST_EVENT.CICD_DOWNLOAD_PROGRESS`。

### 2.25 `sandbox_branches_changed`

- **来源**：宿主 `src-tauri/src/git_worktree/sandbox/notify.rs::branches_changed`，调用点：
  - 网关路由 `security/server/routes/sandbox_branch.rs`：`/secure/sandbox/branch/create`、`/branch/delete`、
    `/branch/merge`、`/secure/sandbox/apply`（主 Agent 的 `subagent_tool` 分支动作），只在成功时发；
  - 卡片命令 `commands/subagent_branches.rs`：`subagent_branch_merge`、`subagent_branch_delete`、
    `subagent_integration_apply`，只在成功时发；
  - `sandbox/release.rs::release`：可写子代理结束、改动提交到分支后（无论 `keep`）。
- **发送方式**：`app.emit("sandbox_branches_changed", payload)`（网关线程借 `agent_browser::app_handle` 取全局句柄，
  未注册时静默跳过）
- **作用域**：全窗口广播
- **典型监听方**：`src/features/subagent-branches/subagentBranchEvents.ts`（hook 订阅，调用 `subagentBranchStore` 刷新）：`thread_id` 已在本窗口加载过分支列表时重拉
  `subagent_branch_list`；没加载过的对话忽略。
- **触发时机**：分支或集成分支的记录 / 提交变了之后；删除对话时的后台清理（`spawn_purge`）不发，对话已不存在。

**当前 payload 事实**：

```json
{ "thread_id": "thread-abc" }
```

- `thread_id`：主对话 id（分支按主对话登记）。
- 类型：生成的 `SandboxBranchesChangedPayload`（源头 `src-tauri/src/git_worktree/sandbox/notify.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::SANDBOX_BRANCHES_CHANGED` ↔ 生成的 `HOST_EVENT.SANDBOX_BRANCHES_CHANGED`。

### 2.26 `island_reveal_requested`

- **来源**：宿主 `src-tauri/src/commands/window_form/reveal.rs::reveal_island`，调用点：
  - 单实例回调 `single_instance::focus_recent_window`（Windows 任务栏固定图标 / 开始菜单再次启动）；
  - `app_lifecycle/run_events.rs::on_run_event` 的 macOS Dock 点击；
  - 托盘左键 / 托盘「显示」（`commands/window.rs::restore_main_window_from_tray`）。
- **发送方式**：`app.emit_to("main", "island_reveal_requested", ())`
- **作用域**：只发给主窗口（岛只挂在主窗口上）
- **典型监听方**：`src/features/island/IslandShell.tsx`，收到后展开胶囊（已是胶囊则无操作）。
- **触发时机**：仅岛形态；工作区形态下上述入口照旧恢复工作区窗口，不发此事件。宿主发之前已把主窗口 show + focus。

**当前 payload 事实**：无（`null`）。名称常量真相源：
`src-tauri/src/ipc/constants.rs::events::ISLAND_REVEAL_REQUESTED` ↔ 生成的 `HOST_EVENT.ISLAND_REVEAL_REQUESTED`。

### 2.27 `peer_inbox_changed`

- **来源**：宿主 `src-tauri/src/peer/inbox.rs::notify`，调用点：
  - 网关路由 `security/server/routes/peer.rs`：`/secure/peer/send`、`/secure/peer/reply` 成功入队后，对收件对话发；
    `delivery="steer"` 且已插进运行中的轮时不发（这条信已被插话认领），回落为排队时照常发；
  - `inbox::settle`：认领被释放（`delivered=false`）后再发一次，让负责的窗口稍后重试；插话认领在流结束时没送达
    （`peer::steer::stream_ended`）或 sidecar 不收时也走这里。
- **发送方式**：`app.emit("peer_inbox_changed", payload)`（网关线程借 `agent_browser::app_handle` 取全局句柄，
  未注册时静默跳过）
- **作用域**：全窗口广播；哪个窗口负责投递由 `peer_inbox_claim` 在认领时判定（对话所属项目被某窗口占用时只有它能认领，
  否则任一工作区窗口都可以，靠租约去重），事件本身不带归属。
- **典型监听方**：`src/features/peer-inbox/`：对话空闲时调用 `peer_inbox_claim`，拿到认领后以
  `systemOrigin="peer_message"` 发出一轮，用户段落盘后 `peer_inbox_settle(delivered=true)`，失败则释放。
  事件是 best-effort：窗口启动 / 重载 / 每轮结束时还会调用 `peer_inbox_pending` 补投。
- **触发时机**：有新的跨对话消息排队，或一次认领被释放之后；对话删除时清掉的排队消息不发。

**当前 payload 事实**：

```json
{ "thread_id": "thread-abc" }
```

- `thread_id`：收件对话 id。
- 类型：生成的 `PeerInboxChangedPayload`（源头 `src-tauri/src/peer/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::PEER_INBOX_CHANGED` ↔ 生成的 `HOST_EVENT.PEER_INBOX_CHANGED`。

### 2.28 `main_close_requested`

- **来源**：宿主 `src-tauri/src/commands/window_close_policy.rs::on_main_close_requested`，由
  `app_lifecycle/run_events.rs::on_window_event` 在主窗口 `WindowEvent::CloseRequested`（任务栏「关闭窗口」、
  Alt+F4、macOS 红色按钮）上 `prevent_close` 后调用。
- **发送方式**：`app.emit_to("main", "main_close_requested", ())`
- **作用域**：只发给主窗口；前端监听方也只在主窗口挂（`listenHostEvent` 是 Any 目标）。
- **典型监听方**：`src/components/chrome/useMainWindowClose.ts`（`AppLayout` 挂载），收到后按前端内存偏好
  再走一次 `request()`：「每次询问」弹 `CloseConfirmDialog`，偏好刚改未落盘时按新值执行。
  兜底监听方 `src/components/chrome/mainCloseFallback.ts`（`AppShell` 常驻）：登录 / 引导 / 升级 / 启动失败页
  没有 `AppLayout`、没有确认框认领时，按这些页面标题栏 × 的同一路径走 `window_close`（主窗口上即退出），
  避免系统关闭被拦下后窗口关不掉。
- **触发时机**：仅当宿主读到的「关闭行为」偏好（`window.closeBehavior`）为 `ask` 且不在岛形态。
  `tray` / `exit` / 缺省由宿主直接收托盘或退出，不发此事件；登录页 / 引导页没有 `AppLayout`，
  其标题栏 × 走 `window_close`，主窗口上直接退出。宿主发之前已把主窗口 show + focus。
  宿主与前端偏好不一致时以宿主落库值为准决定是否发事件。

**当前 payload 事实**：无（`null`）。名称常量真相源：
`src-tauri/src/ipc/constants.rs::events::MAIN_CLOSE_REQUESTED` ↔ 生成的 `HOST_EVENT.MAIN_CLOSE_REQUESTED`。

**0.4.5 任务四十五（45-1）追加**：触发条件扩大到「偏好为 `exit` 且不在岛形态」
（`CloseAction::ExitViaFrontend`）。前端 `useMainWindowClose` 收到后先检查 Office 编辑器里有没有未保存的修改
（`src/features/office-save/`），有就弹「保存 / 不保存 / 取消」，处理完才 `app_exit`。岛形态下 `exit` 仍由宿主直接退出；
`tray` 不变；没有 `AppLayout` 的页面仍由 `mainCloseFallback` 走 `window_close` 直接退出。payload 不变。
已知限制：前端卡死时系统关闭（Alt+F4）退不掉，只能用托盘菜单「退出」（与 `ask` 路径一致）。

### 2.28.1 `tray_exit_requested`（0.4.5）

- **来源**：宿主 `src-tauri/src/commands/tray_exit.rs::request_tray_exit`，托盘菜单「退出」点击时调用
  （原来直接 `exit_with(TrayExit)`）。岛形态或主窗口不存在时仍直接退出，不发此事件。
- **发送方式**：`app.emit_to("main", "tray_exit_requested", request_id)`
- **payload**：请求号（`u32` / `number`）。每点一次「退出」换一个新号，旧请求作废。
- **回话**：前端调 `window_tray_exit_respond(request_id, response)`，`response` 取
  `waiting`（确认框已弹出：宿主停止计时，把主窗口拉到前台）/ `exit`（退出）/ `cancel`（不退出）。
  `exit` 不核对请求号（用户已在确认框里选了保存 / 不保存）；对不上号的 `waiting` / `cancel` 忽略。
- **超时**：宿主发出后 `TRAY_EXIT_RESPONSE_TIMEOUT`（3 秒）内没收到第一次回话（窗口已销毁、页面重载、
  前端卡死），按原行为直接退出；托盘「退出」仍是前端卡死时的逃生口。回过 `waiting` 后不再计时。
- **监听方**：`src/components/chrome/useMainWindowClose.ts`（`AppLayout`）经 `trayExitConfirm`
  检查 Office 与文本 / 代码等全部未保存文件，有就弹「保存 / 不保存 / 取消」（与关闭标签同一个确认框）；
  兜底 `src/components/chrome/mainCloseFallback.ts`（`AppShell` 常驻）在没有确认框认领时立即回话 `exit`。

### 2.29 `conversation_created`

- **来源**：宿主 `src-tauri/src/peer/inbox.rs::notify_created`；调用点是网关路由
  `security/server/routes/peer.rs` 的 `/secure/peer/create`——对话与首封来信都写好后先发本事件，
  紧接着再发 `peer_inbox_changed`（顺序有意义：前端要先钉模型 / 模式，投递循环才用得上）。
  另一个调用点是命令 `thread_schedule_claim`（对话定时 `target = new_thread`）：认领时在原对话当前
  所在项目下建好对话（标题 `<定时标题> · YYYY-MM-DD`，`from_thread_id` = 原对话，沿用原对话记住的
  模型与思考强度），命令返回前发本事件；该运行的 `exec_thread_id` 即新对话（见 §2.54）。
- **发送方式**：`app.emit` 全窗口广播（`create` 可指定目标项目后，发起方窗口与目标项目的占用窗口
  往往不是同一个，只发给占用者的话发起方就收不到）；网关线程借 `agent_browser::app_handle` 取句柄，
  未注册时静默跳过。
- **作用域**：所有窗口都收，由前端 `createdRole` 按本窗口的角色分流（见下）。
- **典型监听方**：`src/features/peer-inbox/openCreatedConversation.ts`（由 `usePeerInbox` 安装）：
  - 开着发起对话、新对话在同一项目：把新对话的模型钉成发起对话的 `modelByThread`、模式设为 Agent Lite，
    刷新会话列表，再把标签加进含发起对话的那一栏，**不切换**当前对话（与以前一致）；
  - 开着发起对话、新对话在别的项目 / 全局：钉模型、刷新侧栏，不开标签（工具卡片下方提示「已在项目 X 新建对话 · 前往」）；
  - 没开发起对话、本窗口当前项目就是目标项目：钉模型、刷新，在聚焦栏开标签（不切换）；
  - 其余窗口：只刷新侧栏。
- **payload**：

```ts
type ConversationCreatedPayload = {
  thread_id: string;
  from_thread_id: string;
  /** null = 全局对话。 */
  workspace_uuid: string | null;
  title: string;
  /** 新对话记住的模型（确认卡上选定的；Agent 没指定时为沿用的发起对话模型），null = 未记录。 */
  model_key: string | null;
};
```

- `thread_id`：新建的普通对话（侧栏可见、用户可接手，不是子代理线程）。
- `from_thread_id`：发起对话；深度思考开关沿用它，`model_key` 不在本窗口可用模型里时模型也沿用它。
- `model_key`：同时写进 `thread.meta.model_key`（与渠道对话共用），`peer_inbox_claim` 的 `thread_model_key` 读的就是它。
- 类型：生成的 `ConversationCreatedPayload`（源头 `src-tauri/src/peer/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::CONVERSATION_CREATED` ↔ 生成的 `HOST_EVENT.CONVERSATION_CREATED`。

### 2.30 `thread_memory_changed`

- **来源**：宿主 `src-tauri/src/recall/thread_memory.rs::notify_changed`，调用点：
  - 网关路由 `security/server/routes/memory/thread.rs`：`/secure/memory/thread/append`、`update`、`forget` 成功后（Agent 的 `memory(scope="thread")` 写入）；
  - Tauri 命令 `commands/thread_memory.rs`：`thread_memory_update` / `thread_memory_delete` 成功后（用户在面板里改 / 删）。
- **发送方式**：`app.emit("thread_memory_changed", payload)`（网关线程借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）
- **作用域**：全窗口广播；同一对话开在多个窗口时一起刷新。
- **典型监听方**：`src/features/chat/thread-memory/useThreadMemory.ts`（输入框上沿「本对话记忆」按钮），只处理 `thread_id`
  等于当前对话的事件，收到后调用 `thread_memory_list` 重读。事件是 best-effort：入口挂载时本来就会读一次。
- **触发时机**：会话级记忆有增删改并已提交之后；失败（冲突、没找到、超上限）不发。删除对话时的级联删除不发。

**当前 payload 事实**：

```json
{ "thread_id": "thread-abc" }
```

- `thread_id`：记忆所属对话 id。
- 类型：生成的 `ThreadMemoryChangedPayload`（源头 `src-tauri/src/recall/thread_memory.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_MEMORY_CHANGED` ↔ 生成的 `HOST_EVENT.THREAD_MEMORY_CHANGED`。

### 2.31 手机随行：`mobile_pair_request` / `mobile_pair_resolved` / `mobile_devices_changed` / `mobile_inbound` / `mobile_relay_state`

- **来源**：宿主 `src-tauri/src/mobile/server.rs`、`service.rs`、`commands.rs`（方案见 `docs/手机随行配对方案.md`）。
- **发送方式**：`app.emit` 全窗口广播。
- **典型监听方**：`src/features/mobile-companion/`（`MobileCompanionHost` 挂在 `AppShell`）。
- `mobile_pair_request`：手机拿着有效二维码令牌来配对，payload `MobilePairRequestPayload { request_id, name, model, os, address, via, expires_at }`；
  `via` ∈ `lan` / `relay`（经中转时 `address` 是中转报来的手机公网 IP）。局域网与中转共用这一个事件和同一个确认框；
  前端弹确认框，用 `mobile_pair_decide(request_id, allow)` 回复，60 秒不回按拒绝。允许之前宿主不签发凭据、不核销令牌。
- `mobile_pair_resolved`：上述请求了结，payload `MobilePairResolvedPayload { request_id, outcome, device_id }`，
  `outcome` ∈ `accepted` / `rejected` / `timeout` / `failed`。
- `mobile_devices_changed`：设备增删、改名、上下线。无 payload，前端重拉 `mobile_status`。
- `mobile_inbound`：已鉴权设备发来的业务帧，payload `MobileInboundPayload { device_id, frame_id, type, body }`，
  `type` ∈ `sync` / `conversation.open` / `message.send` / `need.resolve` / `turn.stop` / `models.list`；前端执行后用 `mobile_ack` 回执。
- `mobile_relay_state`：中转控制连接状态变化（来源 `src-tauri/src/mobile/relay_state.rs`，由 `relay_host.rs` 驱动），
  payload `MobileRelayStatePayload { state, code }`，`state` ∈ `disabled` / `connecting` / `online` / `backoff` / `revoked` / `error`；
  `code` 只在 `backoff` / `revoked` / `error` 时给出，取值见 `docs/error-codes.md` §16。状态未变不重发；
  被停掉的旧控制任务的迟到上报按代号丢弃。冷启动补读见 §5.3 `mobile_relay_state_get`。
  出码（`mobile_start_pairing`）最多等中转首次注册 `QR_RELAY_WAIT_MS`（3 s）；等不到就先出不带 `r/i/j` 的局域网码，
  注册在后台继续。面板拿着这种码时收到 `online` 就自动刷新一次二维码（`useRelayUpgrade`）。
- 类型：生成的 `MobilePairRequestPayload` 等（源头 `src-tauri/src/mobile/events.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::MOBILE_*` ↔ 生成的 `HOST_EVENT.MOBILE_*`。
- 手机设置对话安全档（docs/mode/手机安全档契约.md）：
  - `mobile_safety_key_request`：已配对手机第一次出示审批公钥，payload
    `MobileSafetyKeyRequestPayload { request_id, device_id, device_name, model, fingerprint, expires_at }`；
    所有窗口弹确认框，用 `mobile_safety_key_decide(request_id, allow)` 回复，60 秒不回按拒绝。
  - `mobile_safety_key_resolved`：上述请求了结，payload `{ request_id, outcome }`，`outcome` ∈
    `accepted` / `rejected` / `timeout`；其余窗口据此收起。
  - `thread_safety_changed`：对话安全档或全局默认在宿主变化（revision +1），广播到所有窗口；payload
    `ThreadSafetyChangedPayload { revision, initiator, reason, global_level, conversation_id, level, source,
    expires_at, device_id, device_name }`（`conversation_id=null` 表示只是全局默认变了）。`reason` ∈ `set` /
    `inherited` / `thread_deleted` / `expired` / `imported` / `global_changed`，`initiator` ∈ `desktop` / `mobile` /
    `host`。前端镜像 `threadSafetyStore` 只按它更新，跳号或 `imported` 时重拉 `thread_safety_snapshot`；
    `initiator="mobile"` 时只由主窗口发系统通知。同一变化同时推帧 `thread.safety.changed` 给所有在线手机。
  - 手机帧 `thread.safety.challenge` / `set` / `get` / `global_set` 与 `plugin.toggle`（手机放宽期间点亮
    本电脑模式插件）全部由宿主处理并回执，**不再**经 `mobile_inbound` 转给前端；v1.0 的 `mobile_safety_settle`
    与 `host_verified` 已取消。
- 手机填写密钥类卡片（`docs/手机随行配对方案.md` §6.22，0.4.5）：
  - `mobile_secret_resolved`：手机上填的卡已由宿主写进钥匙串 / 浏览器金库（或已删除、已授权），payload
    `MobileSecretResolvedPayload { need_id, conversation_id, kind, outcome, marker, username }`，**不含任何值**；
    `outcome` ∈ `saved` / `deleted` / `granted`，`marker` 是要回给 Agent 的确认标记（与桌面卡片一致），`username`
    只有 `credential` 卡有。只有主窗口的手机桥（`bridgeSecret.ts`）订阅：代答（答案带 `via: "phone"`）后调
    `mobile_secret_settle(need_id, "answered_on_phone")`。
  - 手机帧 `secret.submit` 由宿主处理并回执，**不**经 `mobile_inbound`；前端只用命令 `mobile_secret_arm` /
    `mobile_secret_claim` / `mobile_secret_settle` 登记、抢锁、了结卡片（三条都不收不回值）。
  - 前端常量：手机随行这 6 个宿主事件（含本事件）集中在 `src/platform/mobileEvents.ts::MOBILE_HOST_EVENT`，
    由 `events.ts` 展开进 `EVENT.HOST`。
- 手机确认同事卡（转发确认 `share_confirm` / 派待办确认 `task_dispatch_confirm`，同事三线接口 §6，0.4.5）：
  - `mobile_colleague_confirmed`：声明了 `colleague_confirm` 的手机确认了卡片、宿主已替手机抢到锁，payload
    `MobileColleagueConfirmedPayload { need_id, conversation_id, kind, note }`。`note` 只有转发卡、且手机给了留言时
    才有；派待办卡没有留言。宿主不执行发送：只有主窗口的手机桥（`bridgeColleague.ts`）订阅，照桌面卡片同一条
    链路发送 / 派出（幂等键、脱敏不变），代答（答案带 `via: "phone"`）后调
    `mobile_colleague_settle(need_id, "answered_on_phone")`；没办成调 `mobile_colleague_settle(need_id, null)`
    把锁放回，宿主回执手机 `colleague_send_failed`。
  - 手机帧 `colleague.submit` 由宿主处理并回执，**不**经 `mobile_inbound`；宿主下行 `colleague.form` /
    `colleague.form.closed`。前端用命令 `mobile_colleague_arm` / `mobile_colleague_claim` /
    `mobile_colleague_settle` 登记、抢锁、了结卡片。只有「上一轮问答」「只发一句话」两种范围的转发卡登记，
    勾选和摘要范围不推表单。
  - 纯终端宿主（没有界面窗口）不发 `mobile_colleague_confirmed`：转发卡、派待办卡都由宿主按前端同口径登记表单、
    替手机执行并回执（`src-tauri/src/mobile/colleague_phone_exec.rs`；回执码见 `docs/error-codes.md` §19.4）。
- 图形版宿主投影（齐5，缺省；界面偏好 `mobile.projection_source = ts` 时退回窗口投影，本事件不发）：
  - 主窗口的手机桥经命令 `mobile_bridge_input(seq, input, actions)` 把整份投影输入 `BridgeInput` 与手机动作
    `BridgeAction`（`snapshot` / `open` / `close` / `watch` / `resolved_by_phone` / `declined_by_phone`）交给宿主，
    宿主用纯终端同一套 `business::view` 算帧、按 500 ms 合并 / 200 ms 增量的节奏推给手机。
  - 窗口投影（`ts`）的窗口装桥时只送一份带 `release` 动作的输入：宿主清掉 host_mode 与这份投影，不再替
    窗口发离线推送（改偏好后重开窗口即切换，重开时再发一次）。
  - `mobile_bridge_needs`（事件名常量在 `src-tauri/src/mobile/events.rs`）：来源
    `src-tauri/src/mobile/window_projection.rs`；宿主 `emit_to` 主窗口；推给手机的
    待处理项变了时发，payload `MobileBridgeNeedsPayload { needs }`（与 `need.opened` 同形的 JSON 列表）。只有主窗口的
    手机桥（`bridgeHost.ts`）订阅，据此同步手机上打开的密钥卡 / 同事卡表单。
  - 系统通知随之改由宿主 `mobile/push_watch.rs` 按提醒总线推，前端 `bridgeNotify.ts` 只维护基线。定时轮也一样：
    `thread_schedule_run_changed` 到终态时由宿主 `host/delivery/attention_hook.rs` 发一条 `ScheduleDone`，定时轮的流
    开跑时已标记（`commands/agent/schedule_turn.rs`），结束时不再发轮次完成 / 失败。

### 2.32 本地 MCP：`mcp_server_status` / `mcp_catalog_changed` / `mcp_policy_changed`

- **来源**：宿主 `src-tauri/src/mcp/events.rs`；调用点 `mcp/service_runtime.rs` / `mcp/service_start.rs`（启动、就绪、退避、故障、工具同步）与 `mcp/service_lifecycle.rs`（停止、空闲回收）。设计见 `docs/mode/本地MCP接入-完整设计.md` §13。
- **发送方式**：`app.emit` 全窗口广播（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。best-effort，设置页挂载时本来会调用 `mcp_list_servers` 读一次。
- **典型监听方**：设置页「本地 MCP」（P1 UI 尚未实现）。
- `mcp_server_status`：某个服务器的状态变了，payload `McpServerStatusPayload { serverId, name, status, lastError }`；
  `status` ∈ `disabled` / `untrusted` / `policy_blocked` / `config_invalid` / `idle` / `starting` / `ready` / `backoff` / `faulted`，`lastError` 为打码后的 `{ code, message }` 或 `null`。
- `mcp_catalog_changed`：`tools/list` 同步后发现有新增 / 变更 / 删除，payload `McpCatalogChangedPayload { serverId, newTools, changedTools, removedTools }`（计数）；前端重拉 `mcp_list_tools`。没有差异时不发。
- `mcp_policy_changed`：企业策略重新加载后，payload `McpPolicyChangedPayload { enabled }`；前端重拉 `mcp_list_servers`。P1 策略按需读取、没有热加载入口，宿主暂不发送（事件名常量与 payload 类型已登记，发送函数随 P2 策略下发一起加）。
- 与设计稿的偏差：设计写的是 `mcp://server-status` 等名字，实现沿用仓库的下划线事件命名。
- 类型：生成的 `McpServerStatusPayload` 等（源头 `src-tauri/src/mcp/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::MCP_*` ↔ 生成的 `HOST_EVENT.MCP_*`。

#### 2.32.1 本地 CLI：`cli_catalog_changed`（0.4.5 W4a）

- **来源**：宿主 `src-tauri/src/cli/events.rs::catalog_changed`；调用点 `cli/service.rs` 的每个写操作（扫描、添加、修改、启用 / 停用、删除、重新检测），在登记表原子写成功后各发一次；写失败（校验不过、条目不存在、IO 失败）不发。发出前已按新登记表同步 `<user_root>/runtime/cli-bin` 的 shim（`cli/shim.rs`，同步失败只记日志，不影响广播）。
- **发送方式**：`app.emit` 全窗口广播（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。best-effort。
- **典型监听方**：能力页「CLI」、「已装载 › 全部」的 CLI 区块（W4a-ui）。前端只拿它当刷新信号，重新调用 `cli_list` 或 `cli_list_available`，不依赖 payload 里的计数。
- **payload**：`CliCatalogChangedPayload { name, newTools, changedTools, removedTools }`（源头 `src-tauri/src/cli/types.rs`，独立结构体，经 specta 导出同名类型）。与 `McpCatalogChangedPayload` 同形，只是 `serverId` 换成 `name`；`name` 为空串表示整表变化（扫描、全部重新检测）。
- 名称常量真相源：`src-tauri/src/ipc/constants/cli_events.rs::CLI_CATALOG_CHANGED`（由 `ipc/constants.rs::events` 重导出并列入 `events::ALL`）↔ 生成的 `HOST_EVENT.CLI_CATALOG_CHANGED`。
- 推荐目录一键安装（`cli_catalog_install`，0.4.7 P2）经同一个 `service::mutate` 写登记表，同样各发一次。

#### 2.32.2 推荐目录登录状态：`cli_auth_changed`（0.4.7 P2）

- **来源**：宿主 `src-tauri/src/cli/events.rs::auth_changed`，只由 `cli/catalog/auth.rs::record` 调用：`cli_catalog_status` 查询、`cli_catalog_login` 开始（记 `logging_in`）、登录流程结束（设备码轮询结束 / 可见终端窗口关闭或等待超时后重新查一次）。**只在状态或账号显示名变化时发**，只是检测时间变了不发。
- **发送方式**：`app.emit` 全窗口广播（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。best-effort。
- **典型监听方**：设置页「推荐」区（P8）的登录状态与按钮；前端订阅 `EVENT.HOST.CLI_AUTH_CHANGED`（`src/platform/abilityEvents.ts`）。
- **payload**：`CliAuthStatus { catalogId, state, accountLabel, checkedAt }`（源头 `src-tauri/src/cli/catalog/types.rs`，经 specta 导出同名类型）。`state` 取 `not_installed` / `logged_out` / `logged_in` / `needs_relogin`（由 P4 同步执行器置位，本期不产出）/ `unsupported_version` / `logging_in` / `unknown`；远程 MCP 条目暂固定 `unknown`（P2b 改由 MCP OAuth 连接状态给出）。状态只在宿主内存，不落盘，重启后重新查。payload 不含设备码、令牌或命令输出。
- 名称常量真相源：`src-tauri/src/ipc/constants/cli_events.rs::CLI_AUTH_CHANGED`（列入 `events::ALL`）↔ 生成的 `HOST_EVENT.CLI_AUTH_CHANGED`。

### 2.33 `thread_link_changed`

- **来源**：宿主 `src-tauri/src/thread_link/service.rs::notify_changed`，调用点：
  - Tauri 命令 `commands/thread_link.rs`：`thread_link_set` / `_remove` / `_remove_all` / `_promote` / `_reorder` 提交成功后；
  - 删除对话：`commands/storage/thread_db.rs::delete_thread`（经 `service::on_thread_deleted`）与删除项目 `storage/workspace_ops.rs::delete_workspace_records`（事务提交后）；
  - 对话改归属项目：`thread_set_workspace`、`team_conversation_set_workspace`、`workspace_reconcile_confirm`（经 `service::refresh_after_workspace_change`）。
- **发送方式**：`app.emit("thread_link_changed", payload)`（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。
- **作用域**：全窗口广播。
- **典型监听方**：主从对话关系 store（`src/features/chat/master-slave/threadLinkStore.ts::startThreadLinkSync`，订阅经 `threadLinkApi.ts::listenThreadLinkChanged`），收到后调用 `thread_link_list` 重拉，左栏分组与标签栏胶囊都读这份 store。事件是 best-effort：左栏挂载时本来就会读一次。
- **触发时机**：有组实际发生变化之后；没有受影响的组（如解除一个本来就不是从对话的对话、重复挂到同一主对话、删除无关对话）时不发。失败（`THREAD_LINK_*` 错误）不发。

**当前 payload 事实**：

```json
{ "master_thread_ids": ["thread-abc", "thread-def"] }
```

- `master_thread_ids`：受影响的主对话 id，去重；包含刚被解散或刚被删除的主对话（这时 `thread_link_list` 里已没有它的组）。改挂时同时含新旧主对话，升主时同时含原主对话与新主对话。
- 类型：生成的 `ThreadLinkChangedPayload`（源头 `src-tauri/src/thread_link/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_LINK_CHANGED` ↔ 生成的 `HOST_EVENT.THREAD_LINK_CHANGED`。
- 与模型侧的关系：本事件只驱动前端重拉，不直接进提示词。模型看到的协作关系由宿主在下一轮发送时按 `thread_link` 现查（`thread_link/turn_context.rs` → `MessageRequest.thread_links`，字段 `co_conversations` / `lead_conversation`，反序列化兼容旧名 `sub_conversations` / `main_conversation`），sidecar 写成 head 键 `co_conversations` / `lead_conversation`。改名前的 head 键 `sub_conversations` / `main_conversation` 已退役：模型看过的，在升级后第一轮同一条 head 里先写 `(none)` 清空、再写新键（`definition_keys.RETIRED_HEAD_KEYS`）。payload 字段 `master_thread_ids` 不改名。

### 2.34 插件独立窗口：`plugin_window_changed`

- **来源**：宿主 `src-tauri/src/plugin/window/events.rs::emit_changed`，调用点为 `ops.rs`（打开）和 `events.rs`（焦点、销毁）。设计见 `docs/mode/插件窗口能力方案.md` §6、§8。
- **发送方式**：`app.emit` 全窗口广播。payload 里没有窗口 label、session token 和 nonce，只有不透明的 `handle`。
- **payload**：`PluginWindowChangedPayload { handle, plugin_id, window_id, state, reason? }`。
  - `state` 取值为 `opened` / `closed` / `focused` / `blurred`。
  - `reason` 只在 `closed` 时出现，取值为 `user`（用户关闭、插件窗口列表关闭、关闭角标）/ `plugin`（插件调用 `window.close`）/ `disabled`（停用、卸载、升级、权限变更）/ `logout`（退出登录、切身份、账号作用域切换）。
- **焦点**：`Focused(false)` 去抖 150 ms，期间收到 `Focused(true)` 就丢弃；状态没变时不重发。
- **典型监听方**：壳页和主窗口，按 `plugin_id` 转成 bridge 事件，发给同插件的 surface；主窗口「插件窗口」列表收到后重拉 `plugin_window_list`。
- **冷启动补读**：`plugin_window_list`（只限工作区窗口调用）。
- 类型：生成的 `PluginWindowChangedPayload`（源头 `src-tauri/src/plugin/window/types.rs`）。名称常量的真相源是 `src-tauri/src/ipc/constants.rs::events::PLUGIN_WINDOW_CHANGED`，对应生成的 `HOST_EVENT.PLUGIN_WINDOW_CHANGED`。

### 2.35 `thread_question_changed`

- **来源**：宿主 `src-tauri/src/thread_question/service_delivery.rs::notify`，调用点：
  - Tauri 命令 `commands/thread_question.rs`：`thread_question_add` / `_answer` / `_answer_batch` / `_void` / `_settle` 提交成功后（`_answer_batch` 按主对话合并，每个主对话一条，只含本批写成的问题），`thread_question_card_settled` 实际标记了记录时（提问卡上作答后前端回写，没有对应记录或已被 sidecar 标过时不发）；
  - 网关路由 `thread_question/routes.rs`：`/secure/question/ask` / `resolve` / `card_answered` 提交成功后（Agent 提问 / 关闭自己的问题 / 提问卡上作答记为已送达；`master_thread_id` 是主对话，从对话的问题也记在主对话组里）；
  - 卡片只读镜像的后台写入器 `thread_question/mirror.rs`：`/secure/question/card_mirror` 入队的快照落库后（一批一个事务，按主对话合并，每个主对话一条；只列 upsert 实际改了的行），以及轮结束清扫（`TurnEndNotice::fire` 投递 `sweep_turn_end`，作废该对话遗留的待结镜像、做留存清理）作废了行时。本进程首次打开 user.db 时的启动清扫（`mirror_apply::sweep_on_first_open`）先于窗口加载问题表，**不发**；
  - 删除对话：`commands/storage/thread_db.rs::delete_thread`（经 `service::on_thread_deleted`）与删除项目 `storage/workspace_ops.rs::delete_workspace_records`（事务提交后）。
- **发送方式**：`app.emit("thread_question_changed", payload)`（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。
- **作用域**：全窗口广播。
- **典型监听方**：主对话的问题表 store，收到后调用 `thread_question_list` 重拉对应主对话；事件是 best-effort，打开问题表时本来就会读一次。
- **触发时机**：问题有实际变化之后，每个受影响的主对话一条：新增、作答 / 改答、作废、结算（送达、软释放、真失败都发；真失败满 3 次时界面据此显示「回传失败」）、对话删除级联作废（`void_by=system`，`void_reason` 为 `source_deleted` / `target_deleted`）。主对话本身被删时 `question_ids` 为空。`thread_question_claim` 不发；迟到的结算（认领已失效）不发；失败（`QUESTION_*` 错误）不发。

**当前 payload 事实**：

```json
{ "master_thread_id": "thread-abc", "question_ids": ["tq_…"], "pending_count": 3 }
```

- `pending_count`：该主对话当前 `pending` 状态的问题数（变化之后的值），含待结的卡片镜像（`card_kind` 非空）。
- 类型：生成的 `ThreadQuestionChangedPayload`（源头 `src-tauri/src/thread_question/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_QUESTION_CHANGED` ↔ 生成的 `HOST_EVENT.THREAD_QUESTION_CHANGED`。

### 2.36 `thread_question_inbox_changed`

- **来源**：同 §2.35 的 `notify`；调用点为 `thread_question_answer`（回答写入后；`agent_card` 问题延后经 `notify_inbox_later`）与 `thread_question_settle`（未送达时）。
- **发送方式**：`app.emit("thread_question_inbox_changed", payload)`。
- **作用域**：全窗口广播；只有当前持有 `thread_id` 对话的窗口应去认领（`thread_question_claim` 内按 `peer::inbox::window_may_deliver` 再校验一次窗口归属）。
- **典型监听方**：回答回传驱动（前端），收到后对 `thread_id` 调 `thread_question_claim`，拼出 `system_origin=question_answer` 的一轮发送，再按结果 `thread_question_settle`。启动与每轮结束时前端也会主动补认领。
- **触发时机**：有回答等着回传到 `thread_id`：作答 / 改答成功（ask_user 提问卡镜像 `source_kind=agent_card` 例外：宿主暂缓认领 `QUESTION_CARD_HANDOFF_MS`=15 秒，到期后由 `service::after_answer` 补发一次，期间认领拿不到它）；结算 `delivered=false`（软释放不带 error、或真失败带 error）且该问题失败次数仍未到 3 次。真失败达到 3 次的问题不再触发（只发 §2.35）。送达不发。

**当前 payload 事实**：

```json
{ "thread_id": "thread-slave" }
```

- 类型：生成的 `ThreadQuestionInboxChangedPayload`（源头 `src-tauri/src/thread_question/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_QUESTION_INBOX_CHANGED` ↔ 生成的 `HOST_EVENT.THREAD_QUESTION_INBOX_CHANGED`。

### 2.37 `thread_error_notice_changed`

- **来源**：宿主 `src-tauri/src/commands/thread_error_notice.rs::notify_changed`，调用点：`thread_error_notice_report`
  写入成功（对话已落库）与 `thread_error_notice_clear` 确实删到一行之后。
- **发送方式**：`app.emit("thread_error_notice_changed", payload)`（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。
- **作用域**：全窗口广播。
- **典型监听方**：当前无。错误条只在发起窗口的内存里展示，别的窗口不据此改 UI；前端同步模块
  `src/features/chat/errors/errorNoticeSync.ts` 只负责上报 / 清除。事件留给后续多窗口同步与调试面板。
- **触发时机**：错误条结构化报告写入 / 清除并已提交之后；对话不存在、校验失败时不发。删除对话时的级联删除不发。

**当前 payload 事实**：

```json
{ "thread_id": "thread-abc" }
```

- 类型：生成的 `ThreadErrorNoticeChangedPayload`（源头 `src-tauri/src/commands/thread_error_notice.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::THREAD_ERROR_NOTICE_CHANGED` ↔ 生成的 `HOST_EVENT.THREAD_ERROR_NOTICE_CHANGED`。

### 2.38 `issue_changed`

- **来源**：宿主 `src-tauri/src/issues/events.rs::changed` / `changed_many`，调用点：
  - Tauri 命令 `commands/issue_store.rs`：新建、回复、验收、批准或驳回越档、停止、结束、恢复、重试投递，写入成功后经 `announce` 发出；
  - `commands/issue_delivery.rs::issue_delivery_settle`：结算后派生状态可能变化（排队中→进行中，或→投递失败）；
  - 网关路由 `security/server/routes/issue.rs`：Agent 的 `issue` 工具上报进展、提问、交付、验收；
  - `issues::gate::guard_blocking`：越档动作被拦时，任务转为「等我审」；
  - 删除对话时的收尾 `commands/issue_store.rs::on_thread_deleted`：关联标为已删除；
  - `issues::links::record_async`：`/secure/sandbox/commit`、`/secure/sandbox/branch/merge`、提交式 `/secure/sandbox/apply` 成功后自动写入分支 / 提交关联，只对真正新增了关联的任务发出。
  - 双向同步后台循环 `issues/sync/runner.rs::tick_user`：拉取时把飞书项目已映射工作项上的新评论追加为只读历史（`external_comment`）后，对这些任务各发一次（`TickReport.applied_issues`）；出站项转 failed 的任务同样发出。
  - 回写来源（Q175-D4）：命令 `commands/issue_writeback.rs`（回复来源、确认发送、不回写、重试）写入成功后发出；外部任务准入轮询 `issues/intake/runtime.rs::record` 在一轮里结算了完成回写或接入回执（发出或标为失败）时，对相关任务各发一次（`TickReport.issues`）。监听方顺带调 `issue_writeback_get` / `issue_writeback_attention` 重读回写状态，不新增事件。
  - 0.4.7 P6 外部审批同意 / 拒绝（`issues/platform/ext_decide_host.rs::announce`，命令 `issue_ext_decide` 与 `/secure/issue/ext/decide`）：定了的决定涉及已接受的任务时发出。任务历史追加 kind `ext_decided`（常量 `issues/history_kind.rs::EXT_DECIDED`，actor `self`，正文只有结果：已同意 / 已拒绝 / 他人处理 / 撤销或不再归我，常量 `ext_decide_constants::HISTORY_*`，不写拒绝理由）；不关任务。
  - Q175-D6 同事接手（开关 `COLLEAGUE_TASK_ENABLED` 默认关）：`commands/issue_colleague.rs::issue_reassign`（改回自己、改给 Agent、派给同事，写入成功后经 `announce`；改给 Agent 同时会发 `issue_delivery_changed`）；`commands/issue_colleague_task.rs` 的 `issue_colleague_task_action`（UB 回的派任务状态写回本机、接收方「接受」落本机待办后）与 `issue_colleague_task_sync`（逐条拉 UB 状态，只对真正变化的任务发出）。不新增事件名，也不新增 `share.task_status` 一类的宿主事件：派任务状态变化的通知仍走 UB 通知 → 前端调 `issue_colleague_task_sync` 拉取，拉到变化后由这里广播。
- **发送方式**：`app.emit("issue_changed", payload)` 全窗口广播（通过 `agent_browser::app_handle` 拿全局句柄，句柄未注册时静默跳过）。
- **典型监听方**：`src/features/issues/useIssueHostEvents.ts`（由 `usePeerInbox` 挂在 `AppShell` 上），收到后调用 `issue_list` + `issue_inbox` 重读列表与收件箱计数，再调 `issue_get` 重读已打开的详情。这是 best-effort 通知，挂载时本来就会先读一次。
- **触发时机**：任务数据已经提交之后。写入失败、校验失败时不发。

**当前 payload 事实**：

```json
{ "issue_id": "iss_abc" }
```

- 类型：生成的 `IssueChangedPayload`（源头 `src-tauri/src/issues/model.rs`，未加 `rename_all`，字段是蛇形）。名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::ISSUE_CHANGED` ↔ 生成的 `HOST_EVENT.ISSUE_CHANGED`。

### 2.39 `issue_delivery_changed`

- **来源**：宿主 `src-tauri/src/issues/events.rs::delivery`，调用点：
  - `commands/issue_store.rs::announce`：本人写操作成功后，对任务的执行会话和验收会话各发一次；
  - 网关路由 `security/server/routes/issue.rs`：Agent 交付或验收后，对下一个该接手的会话发出；
  - `issues::service::open`：本进程第一次打开任务库时做重启收尾，对需要补发「应用刚重启」说明的执行会话发出。
  - 认领被释放（`delivered=false`）时**不发**：前端投递循环自己按 `ISSUE_ERROR_RETRY_MS` 重试，宿主的退避时间由下一次认领返回的 `retryAt` 告知。
- **发送方式**：`app.emit` 全窗口广播。由哪个窗口投递，看 `issue_delivery_claim` 认领时的归属判定，事件本身不带归属。
- **典型监听方**：`src/features/issues/issueDeliverer.ts`。对话空闲时调用 `issue_delivery_claim`，拿到认领后把内容当作**普通用户消息**发出（正文带宿主给的结构化前缀 `[StablEdge 任务派发 … 来源=本人派发的任务]`，不带 `systemOrigin`），用户段落盘后调用 `issue_delivery_settle(delivered=true)`。发送被拒或超时就结算为失败，宿主按退避表重排；认领结果里带 `retryAt` 时，到点再认领一次。窗口启动和对话忙转闲时会调用 `issue_delivery_pending` 补投。
- **边界**：入队时宿主断言发起人是本人（`ISSUE_ACTOR_NOT_SELF`）。外部来源（41-3）不能走这条普通用户消息路径。例外（Q175-D5）：外部来源由本人在界面上点「接入」并交给 Agent 的任务，首派以本人身份入队，前缀为 `来源=外部消息、本人接入的任务`；授权发起人仍记外部来源，档位封顶 `local_edit`（只做到本地，提交 / 推送 / 对外发送转「等我审」）；后续以外部发起人名义的投递只对带 `user_handoff` 准入事件的这条任务放行。

**当前 payload 事实**：

```json
{ "thread_id": "thread-abc" }
```

- 类型：生成的 `IssueDeliveryChangedPayload`（源头 `src-tauri/src/issues/model.rs`）。名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::ISSUE_DELIVERY_CHANGED` ↔ 生成的 `HOST_EVENT.ISSUE_DELIVERY_CHANGED`。

### 2.40 `sync_domain_updated`

- **来源**：宿主 `src-tauri/src/sync/events.rs::domain_updated`，由 `sync/pullers.rs` 在某个同步域拉取成功、本地已落地之后调用。
- **发送方式**：`app.emit("sync_domain_updated", payload)` 全窗口广播（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。
- **作用域**：全窗口广播；只在当前账号作用域内发（账号切换后 `sync_deactivate` / 新一代 `sync_activate` 让旧轮次的结果按 epoch 丢弃）。
- **典型监听方**：
  - `src/features/enterprise-skills/enterpriseSkillSync.ts`：`domain=skill_catalog` 时把 `skill_catalog` 结果交给原有回调（刷新 Skill 列表）。
  - `src/features/notifications/useNotificationSync.ts`：`domain=notifications` 时调用 `notifications_list` 重读快照，刷新铃铛徽标与列表。
  - 派发白名单设置页（待办整改交付）：`domain=dispatch_prefs` 时调用 `dispatch_allowlist_list` 重读；任务详情的执行权限状态行可同时重读 `issue_exec_cap_get`（默认值随名单变）。
- **`dispatch_prefs` 域**（派发白名单，UB 契约 v2，迁移 056）：用户级快照域，宿主每次 `since=0` 拉全量，落到内存快照（`issues/dispatch_allowlist.rs`，按本机任务库即企业 + 账号隔离，不落库）后发本事件，`revision` 为该域的号。设置页写操作（`dispatch_allowlist_set` / `_remove`，走 REST 镜像在线执行）成功后也发一条（写回的号先记为已知，同一号不再拉）。到期不发事件：宿主按用 UB `server_now` 修正过的本机时钟判 `now >= expires_at`，下一次放行判定或列表重读时生效。重启后第一次拉到之前，读执行权限状态或认领投递会先补拉一次（最多等 3s）。
- **触发时机**：版本号来源有三个——UB 响应头 `X-StableEdge-Revisions`、DAB done / error 帧的 `revisions`（兼容旧字段 `skill_catalog_revision`）、宿主空闲对账（`op=notify`，`RECONCILE_INTERVAL_MS` 30 分钟）。只有某域版本号比本地新时，调度器才单飞拉取；版本号不变不拉、不写、不发事件。拉取失败不发。排队后的等待按提示来源（`sync/scheduler.rs::HintSource`）区分：
  - `Local`（本机响应头、DAB done 帧、激活 / 重连对账、push 回执）：只合并 `LOCAL_HINT_COALESCE_MS`（300 ms），不加随机等待，本人或本机触发的变化 2 秒内可见；
  - `PushChange`（推送通道送来的单条变更，推送通道接入后使用）：`HINT_DEBOUNCE_MS`（1.5 s）+ 0～`PUSH_JITTER_MAX_MS`（2 s）；
  - `PushReconnect`（同一推送循环断线重连后的 hello，`PushHintKind::Rehello`；维护者 11-05 定稿）：`HINT_DEBOUNCE_MS`（1.5 s）+ 0～`PUSH_JITTER_MAX_MS`（2 s）；
  - `Broadcast`（循环首次 hello，即启动 / 登录 / 作用域切换后的第一次连上；30 分钟定时对账）：`HINT_DEBOUNCE_MS`（1.5 s）+ 0～`PULL_JITTER_MAX_MS`（10 s）。两种 hello 都打 `sync push hello reconciled` 对账日志。
  - 已排队的域再收到提示（Q278-8，`sync/hint_rearm.rs`）：只有随机等待上限**严格更小**的来源（如广播档排队后来了 `PushChange` / `PushReconnect`）才按新来源重抽一次，取 `min(现有到期, 新到期)` 并记下新档位；同档或更慢档不重抽（广播风暴下反复抽样取 min 会把错峰抵消）。`Local` 行为不变（总是计算、只提前）。到期时间被立即请求 / 补跑 / 退避改写后档位记录自动失效。
  - hello 对账日志字段（`sync/push/hello_log.rs`，Q278-3）：`epoch`、`server_revs`（服务端各域版本号）、`local_cursors`、`pull`（排队拉取的域，空为 `none`）。`local_cursors` 只对可拉取域（`PULLABLE_DOMAINS`：`skill_catalog` / `notifications` / `dispatch_prefs` / `policy`（0.4.6 系统通知 R9 起））写整数 cursor；只记版本号、不拉取的域（`collab` / `notice` / `seat` / `quota`）写 `record-only`（常量 `HELLO_RECORD_ONLY`），不再显示误导的 `:0`。只改日志，不改调度行为。
  - 响应头接入点：宿主企业 Skill UB 客户端、`/api/v1/sync` 客户端、凭据 broker 的 userbackend op（`credentials/userbackend.rs`，鉴权刷新 / 切企业 / 登出）；前端经 `apiClient` 发出的 UB / DAB 请求（额度、DAB 非流式等）在 `AuthManagerRefresh.responseWithRetry` 成功后由 `src/api/revisionsHeader.ts` 读头并转交 `sync_note_revisions`（同一头值去重）。
  - 目前还没有真正的服务端推送通道：他人操作引起的变化，要靠本机下一次请求的响应头带回，或者等定时对账才能看到。
  - 推送不可用时的短轮询（预留）：`SyncService::set_push_fallback_poll(true)` 后对账改按 `PUSH_FALLBACK_POLL_INTERVAL_MS`（60 秒，用户 Q74 11-02 定）跑，`false` 恢复 30 分钟；由推送连接状态驱动，接入前没有调用方。
  - 推送立即重连（Q257③，不新增事件，只写宿主日志）：`sync_reconnect`（前端 `online`）在推送循环已在跑时要求它立即重连并重置退避（不等 45 s 心跳超时，日志 `sync reconnect: pull_now + push restart` / `sync push restart requested`）；任一域拉取成功或对账（`op=notify`）成功时，若推送正处于普通退避等待，立即重连并重置退避（日志 `sync push reconnect triggered: server reachable while push backing off`，`trigger=pull_ok|reconcile_ok`）。同一原因 `NUDGE_MIN_INTERVAL_MS`（5 s）内只触发一次；推送在线时拉取成功不触发，`bye replaced` / 入口未部署的上限退避也不被拉取成功打断。细节见 `docs/error-codes.md` §11.2.1。
  - 对账成功日志（Q278-4，`sync/reconcile_log.rs`）：对账（`op=notify`）成功且结果落到当前作用域后，打 INFO `sync reconcile ok`，字段 `trigger`（`periodic` 定时 / 短轮询、`bootstrap` 激活首轮、`reconnect` 网络恢复；常量 `RECONCILE_TRIGGER_*`）、`changes`（服务端比本地新的域，`域:本地->服务端`，没有为 `none`）、`pull`（排队拉取的域）、`elapsed_ms`（取会话 + notify 请求耗时）、`suppressed`（上次打出后被限频吞掉的无变化对账次数）。限频（维护者 11-05 定）：有域变化或有域被调度时**每次都打**；版本号全一致的对账（推送不可用时 60 秒一次的短轮询、30 分钟定时对账）按 `RECONCILE_OK_QUIET_LOG_INTERVAL_MS`（600 000 ms）限频，每 10 分钟最多一行 `changes=none pull=none`，用来确认兜底轮询在跑；对账失败（取会话 / notify 出错）之后的第一次成功不受限频，必打。限频状态在 `reconcile_log::QuietLimiter`（时间由调用方传入，测试可注入）。不含作用域键与令牌。失败 / skipped 仍走原有 `sync reconcile skipped` 等日志。
  - 拉取完成日志：worker 在每次拉取成功后打 DEBUG `sync pull done`（`domain` / `since` / `applied`）；notifications 域另打 INFO `sync pull notifications done`（`since_start` / `applied` / `pages`），用于区分「没有新数据」与「漏拉」。
  - 过期作用域丢弃（Q271）：notifications 分页拉取开始时记下 epoch，每页落地前、记录响应头版本号前、发本事件前各比对一次（落地与记录还在快照 / 调度器锁内复核）；对账（`op=notify`）结果回来时同样比对。epoch 变了（中途 `sync_deactivate` / 换号 `sync_activate`）就整轮丢弃：不写快照、不推进游标、不调度、不发事件，不算失败也不重试，打 INFO `sync pull dropped stale epoch`（`domain`=`notifications`|`reconcile`、`started_epoch`、`current_epoch`，不带作用域键）。前端 `notificationStore` 在 `reset()` 之后才放行本事件；`useEnterpriseSkillSync` 先等 `sync_deactivate` 返回再清空通知镜像。
  - notifications 域分页（`sync/notifications_pager.rs`）：`full_resync=true` 的那页就是全量第一页，只有本轮第一页清空本地，`has_more` 时续拉到底（上限 `NOTIFICATIONS_MAX_PAGES`），整轮结束后只发一次事件；续拉中出现不前进的 `full_resync` 时停止并记日志。某页 `ext.resync=true` 后，后续续拉请求体带 `"ext":{"resync":true}` 直到 `has_more=false`。`notifications_mark`（`op=push`）成功后立即再拉一次通知域，带回权威计数。
  - 未读口径（Q278-5）：与 UB `COUNT_SQL` 一致，**撤回的通知不算未读**（`resolution.result == "revoked"`，宿主常量 `NOTIFICATION_RESULT_REVOKED` / 前端 `NOTIFICATION_RESULT_REVOKED`，判定在 `sync/notifications_unread.rs` 与 `src/features/notifications/unreadRules.ts`）。快照 `unread_count` 优先用服务端 `ext.unread_count`（服务端已排除撤回）；无服务端计数时的本地计数、就地处理 / 5904 冲突后的 ±1 修正都排除撤回；前端蓝点（消息中心行、share 行）与打开即已读的目标同样排除，撤回条目不再发 `read`。`read_at` 原样保留，不在本地改写。share 类撤回仍按契约直接从列表移除。
- **当前 payload 事实**：

```json
{ "domain": "notifications", "revision": 345, "skill_catalog": null }
```

- `domain`：`skill_catalog` / `notifications`（可拉取域，见 `sync/service.rs::PULLABLE_DOMAINS`）。
- `revision`：本次落地后的本地版本号。
- `skill_catalog`：仅 `domain=skill_catalog` 时给出，为生成的 `EnterpriseSkillSyncResult`；其它域为 `null`。
- 类型：生成的 `SyncDomainUpdatedPayload`（源头 `src-tauri/src/sync/types.rs`）；名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::SYNC_DOMAIN_UPDATED` ↔ 生成的 `HOST_EVENT.SYNC_DOMAIN_UPDATED`。
- 冷启动补读：`sync_status`（各域已知 / 目标版本号、是否在拉取）与 `notifications_list`（通知快照）。

### 2.41 插件窗口间通信：`plugin_surface_message`

- **来源**：宿主 `src-tauri/src/plugin/window/messaging.rs::post_message`，由命令 `plugin_surface_post_message` 触发（插件调用 bridge 方法 `surface.post_message`，宿主前端代为转发）。设计见 `docs/mode/插件窗口能力方案.md`「W4 设计」。
- **发送方式**：`emit_to` 定向投递，**不全局广播**。投递对象：
  - 目标可能落在宿主窗口（`target` 不是 `window`）时，投给全部宿主工作区窗口（`main`、`workspace-*`），接收端前端再按 `plugin_id` 和 `target` 过滤；
  - 目标可能落在插件窗口（`all` / `window`）时，只投给**同插件**的插件窗口（`plugin-window-*`）；带 `window_handle` 时只投给那一个窗口；
  - 发送方自己的窗口不投递：同一 webview 内的其他 surface 由发送方前端用命令返回的 `from` 在本地投递，发送方 surface 本身不会收到自己的消息。
- **payload**：`PluginSurfaceMessagePayload { plugin_id, target, from: { surface_kind, window_handle? }, data }`。`plugin_id` 与 `from` 由宿主按调用方窗口 label（插件窗口）或 surface 会话（工作区窗口）裁定，插件无法伪造；payload 里没有窗口 label、session token 和 nonce。
- **转成 bridge 事件**：接收窗口的 `surfaceMessagingRuntime` 把它转为 bridge 事件 `surface.message { from, data }`，只发给同插件、命中 `target` 的存活 surface。
- **限制**：`data` 序列化后 ≤ 64 KiB，每插件每秒 ≤ 60 条；超限由命令返回错误（见 `docs/error-codes.md` §20.1），不发事件。
- **典型监听方**：每个挂了 `PluginSurfaceHost` 的窗口（主窗口、工作区窗口、插件窗口壳页），由 `retainPluginSurfaceMessaging` 引用计数地订阅。
- 类型：生成的 `PluginSurfaceMessagePayload`（源头 `src-tauri/src/plugin/window/messaging_types.rs`）。名称常量的真相源是 `src-tauri/src/ipc/constants.rs::events::PLUGIN_SURFACE_MESSAGE`，对应生成的 `HOST_EVENT.PLUGIN_SURFACE_MESSAGE`（需 `npm run codegen:ipc`）。

### 2.42 插件网页窗口：`plugin_window_web_navigated`

- **来源**：宿主 `src-tauri/src/plugin/window/web/notice.rs`。网页窗口（`contributions.windows[].content` 为 `web_allowlist`，0.4.5 起）的子 WebView 主框架导航完成时发一次；导航、子框架、弹窗、下载或证书错误被拦截时也发一次。设计见 `docs/mode/插件窗口能力方案.md` §3.1、§9。
- **发送方式**：`app.emit` 全窗口广播。payload 里没有窗口 label，也没有路径和查询串（里面可能带令牌），只有不透明的 `handle`、主机和注册域。
- **payload**：`PluginWindowWebNavigatedPayload { handle, plugin_id, window_id, host, registrable_domain, blocked_code? }`。
  - `host`：完整主机，非默认端口会带上，IDN 保持 punycode 原样。
  - `registrable_domain`：注册域（eTLD+1，用 `plugin/protocol/v3/public-suffixes.json` 加单级顶级域判断）；目标是 IP 时就是这个 IP 字面量。
  - `blocked_code`：只在被拦截时出现，值为 `PLUGIN_WINDOW_WEB_NAVIGATION_BLOCKED`。这时 `host` 和 `registrable_domain` 指的是被拦截的目标，而不是当前页面。
- **典型监听方**：目前没有。预留给宿主域名条（`src/features/plugin-window/WebDomainBar.tsx`），等 C2 合并后作为子 webview 接入（方案 B）。0.4.5 里由原生标题栏承担同样的提示：宿主写入「插件名 · 注册域（完整主机）」，被拦截时临时追加「 · 已拦截 X」，5 秒后恢复。
- **冷启动补读**：无。窗口标题本身就是当前状态。
- 类型：生成的 `PluginWindowWebNavigatedPayload`（源头 `src-tauri/src/plugin/window/web/mod.rs`）。名称常量的真相源是 `src-tauri/src/ipc/constants.rs::events::PLUGIN_WINDOW_WEB_NAVIGATED`，对应生成的 `HOST_EVENT.PLUGIN_WINDOW_WEB_NAVIGATED`（需要跑 `npm run codegen:ipc` / `codegen:commands`）。

### 2.43 `issue_sync_changed`

- **来源**：宿主 `src-tauri/src/issues/sync/events.rs::changed`，调用点：
  - 后台同步循环 `issues/sync/runner.rs`：某个平台这一轮有出站发送 / 转失败 / 退避重排，或拉取有结果（含拉取失败），或记了冲突提示；
  - Tauri 命令 `commands/issue_sync.rs`：写凭据、断开、保存绑定、重试出站、冲突已知悉成功之后。
  - 0.4.7 外部来源：调度器 `issues/platform/scheduler.rs` 每轮结束（含登录失效暂停）；P8 宿主命令 `commands/issue_ext_source.rs` 的 `issue_ext_source_set_enabled`（H2）、`issue_ext_source_refresh`（H3）成功之后，payload 的 `platform` 是来源 id。前端据此重读 `issue_ext_sources_status`（H1）。
  - Q307「同步到」不新增事件：`issue_sync_route_set`（`commands/issue_sync_route.rs`）成功后复用 `issue_changed`（该任务 id）；之后新加平台的出站由 runner 发出时照常发本事件。任务详情的「同步到」（`SyncRouteDetailRow.tsx`）监听本事件重读 `issue_sync_route_get`。
- **发送方式**：`app.emit("issue_sync_changed", payload)` 全窗口广播（借 `agent_browser::app_handle` 取全局句柄，未注册时静默跳过）。
- **典型监听方**：设置页「任务同步」一节（`src/features/issues/sync/IssueSyncSection.tsx`）重读 `issue_sync_platforms`；任务收件箱（`IssueSyncConflictList.tsx`）重读 `issue_sync_conflicts`。best-effort，挂载时本来就先读一次。
- **边界**：只是「状态变了」的通知，不带凭据、不带外部正文。外部变更本身不经这个事件进前端，只交给准入流程（`ExternalChangeSink`，41-3）。

**当前 payload 事实**：

```json
{ "platform": "github" }
```

- `platform`：`github` / `feishu_project`；冲突已知悉时为空串（不分平台）。
- 类型：生成的 `IssueSyncChangedPayload`（源头 `src-tauri/src/issues/sync/types.rs`）。名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::ISSUE_SYNC_CHANGED` ↔ 生成的 `HOST_EVENT.ISSUE_SYNC_CHANGED`。

### 2.44 `issue_intake_changed`

- **来源**：宿主 `src-tauri/src/issues/intake/runtime.rs::announce`，调用点：
  - Tauri 命令 `commands/issue_intake.rs`：接入、拒绝、重试回复成功后带 `intake_id` 发出；保存准入设置后不带 id（整表重读）；
  - 轮询循环 `runtime.rs::record`：一轮里有新入列、研判完成、自动接入或回复状态变化时不带 id 发出（自动接入的任务另发 `issue_changed`）。
- **发送方式**：`app.emit("issue_intake_changed", payload)` 全窗口广播（借 `agent_browser::app_handle`，句柄未注册时静默跳过）。
- **典型监听方**：`src/features/issues/useIssueHostEvents.ts`，收到后调用 `issue_intake_list` 重读「待接入」列表与计数。best-effort 通知，挂载时本来就先读一次。
- **触发时机**：数据已提交之后；校验失败、写入失败时不发。本机未运行时不轮询、不发；下次启动按游标回退补拉。

**当前 payload 事实**：

```json
{ "intake_id": "trg_ab12…" }
```

- `intake_id` 可为 `null`（整表重读）。
- 类型：生成的 `IssueIntakeChangedPayload`（源头 `src-tauri/src/issues/intake/types.rs`，未加 `rename_all`，字段是蛇形）。名称常量真相源：
  `src-tauri/src/ipc/constants.rs::events::ISSUE_INTAKE_CHANGED` ↔ 生成的 `HOST_EVENT.ISSUE_INTAKE_CHANGED`。
- 冷启动补读：`issue_intake_list`（列表、待处理数、模式、本进程最近一次轮询时间与错误）。
- 新待办的系统通知不另设事件（系统通知方案 R4）：图形版前端收到本事件后自己比对待处理列表；纯终端宿主在
  `announce` 里重读待处理列表（`issues/intake/notify_new.rs`，启动时只记下、不提醒，跳过 `notify_quiet`），
  把新出现的合成一条宿主提醒 `AttentionKind::TodoNew`（`host/attention_inbox.rs`）。
- 设置 › 接入「最近研判」不新增事件：收到本事件或打开设置页时调只读命令 `issue_intake_last_report`
  （`commands/issue_intake_report.rs`，返回 `IntakeTickSummary | null`：本轮入列、重复、研判、研判失败、延后、
  自动接入、回复、错误条数与前几条截断错误；只在本进程内存，`runtime.rs::record` 每轮覆盖）。
- Q308 公开仓库接单不新增宿主事件：外部人员的单入列时在 `issue_intake_event` 追加准入事件 kind
  `actor_trust`（`intake/public_gate.rs::mark`，与入列同事务，detail 只有 `trust` / `repo` / `actor_key`，不含正文），
  随后照常经本事件通知前端重读；列表项的 `actorTrust`（`member` / `external`）由这条事件推导，前端据此显示
  「外部人员」标签。被限流挡掉的触发（过滤原因 `rate_limited`）不入列、不发本事件。
  外部人员在有待接入的 issue 下没 @ 我的评论（审查遗留 #2）只在那一行上追加准入事件 kind `thread_followup`
  （detail 只有 comment_id），准入结果为 Duplicate，不新增行；所在 issue 已是任务时按 `not_directed` 过滤。
- 0.4.7 外部任务平台（P5）也不新增宿主事件：调度循环 `issues/platform/scheduler.rs::announce` 在一轮全量比对
  有新入列或宿主作废时不带 id 发本事件。宿主作废（外部条目内容变了 / 平台侧已结束）把仍待处理的行改成
  `rejected`、`decided_by=host`，在 `issue_intake_event` 追加 kind `host_voided`（`intake/host_void.rs`，常量
  `event_kind::HOST_VOIDED`，detail 只有原因 `superseded` / `expired`，不含正文）；这些行不进 `issue_intake_list`
  （不是本人拒绝的，P8 另行显示）。冲突与回写涉及的任务另发 `issue_changed`，每轮另发 `issue_sync_changed`。
- 0.4.7 P6 外部审批在本机同意 / 拒绝后已在平台生效（或回读发现已被别人处理）：仍待处理的待接入由宿主关掉，
  `rejected`、`decided_by=host`（`intake/constants.rs::DECIDED_BY_HOST`）、`decision_reason=ext_decided`
  （`event_kind::REASON_EXT_DECIDED`），在 `issue_intake_event` 追加 kind `ext_decided`（`event_kind::EXT_DECIDED`，
  `intake/host_void.rs::decide_pending`），detail 只有结果：`approve` / `reject`（本人的决定生效，取值即
  `DecisionKind::as_str`）或 `other`（别人处理过，`ext_decide_constants::DETAIL_OTHER`），不含理由与正文；外部已撤销或
  不再归我的按 `host_voided`（原因 `expired`）处理。这些行同样算宿主作废（`is_host_voided`），本人不能手动恢复。
  发出方是 `issues/platform/ext_decide_host.rs::announce`（带 `intake_id`），另发 §2.65 `issue_ext_decision_changed`。
- Q315 外部任务执行封顶的「放开」也不新增宿主事件：在 `issue_intake_event` 追加 kind `exec_cap`
  （`issues/exec_cap_release.rs::record`，常量 `intake/store.rs::event_kind::EXEC_CAP`，detail 只有 `issue_id`，
  不含正文）。来源两处：接入卡片「交给 Agent」时勾「允许执行」（`allowExec: true`，与外部交接同事务）；
  任务详情点「放开」（宿主命令 `issue_exec_cap_release`，确认一次，挂到该任务最早一条接入记录上）。
  「不允许」同样不新增宿主事件：宿主命令 `issue_exec_cap_revoke` 追加 kind `exec_cap_revoked`
  （`event_kind::EXEC_CAP_REVOKED`，detail 只有 `issue_id`，挂同一条接入记录）；「跟随默认」
  `issue_exec_cap_clear` 追加 kind `exec_cap_cleared`（`event_kind::EXEC_CAP_CLEARED`）。
  三种事件都只追加，按写入先后（rowid）取最新一条定手动值：`exec_cap` 允许、`exec_cap_revoked`
  不允许、`exec_cap_cleared` 或都没有即跟随默认（`issues/exec_cap_choice.rs`）。默认值不落库、每次现算：
  本机收到的同事派任务且派发人是垂直上级（只认只读详情 `GET /api/v1/shares/{share_uuid}` 回包
  `task.assigner_relation.is_vertical_superior`，通知载荷与改状态回包不参与；宿主只存内存快照，key 是本机
  任务库（企业 + 账号）+ share_uuid，只在本机是接收方时写入；开工或续跑认领投递、详情读状态时快照没有或
  过期、判定发现快照用过 5 分钟时重新拉；10 分钟失效不沿用旧值，人员调岗或离职最多延迟 10 分钟生效）为
  允许（原因 `vertical_superior`）；派发人在本人的派发白名单里（同步域 `dispatch_prefs`，见 §2.40；须有条目、未移出、
  `active`、未到期）为允许（`allowlisted`）；上级关系快照没有或过期为不允许（`relation_unknown`，照常按
  `ISSUE_EXEC_CAP_DENIED` 拒绝，原因后附「正在核对派发关系，请稍后重试」，后台已在重拉）；仍在名单但已到期为
  `allowlist_lapsed`；其余同事（不在名单、已移出、派发人已不是本企业在职成员）`not_allowlisted`、其他外部来源
  `external_source`，都不允许。每次读到关系在 `issue_audit` 追加 kind `assigner_relation`
  （结果 allowed 即是上级，原因 `vertical_superior` / `not_vertical_superior` / `relation_missing` /
  `fetch_failed`，detail 只有 `share_uuid` 与 `fetched_at`）。允许即 `local_edit`，不允许即
  `no_exec`；改动不中断正在跑的命令，下一次放行判定起生效。手动值已是目标值的不重复记；没有手动值时只有
  默认值恒为不允许的（其他外部来源）「不允许」不记，默认值会随关系变的照样记下手动值。详情页状态行用只读命令
  `issue_exec_cap_get` 读取（含生效值、默认值与原因、手动值、`manualEditable`），不靠事件推送。

### 2.45 `channel_delivery_notice`

- **来源**：宿主 `src-tauri/src/channel/delivery_notice.rs::emit_if_any`，调用点 `channel/service.rs::resolve_delivery`（连接器回 ack 时）。`reserve_outbound` 对 Send / File 两类可见投递登记 `DeliveryTarget`（provider、账号、会话、经 `peer_route::thread_for_peer` 找到的对话），ack 带错误码时结算。
- **用途**：渠道没有把回复送到对方，而原因用户能处理（让对方再发一条），桌面端弹一条提醒。命名不带渠道名，任何渠道回同样的码都走这里。
- **发送方式**：`app.emit` 全窗口广播（借 `agent_browser::app_handle` 取句柄，未注册时静默跳过）。
- **触发码白名单**：`NOTICE_CODES` = `CHANNEL_REPLY_WINDOW_EXPIRED`、`CHANNEL_REPLY_QUOTA_EXHAUSTED`；其余码不发。
- **节流**：同一 (provider, account, peer, code) 在 `NOTICE_THROTTLE_MS`（10 分钟）内只发一次；待结算表上限 `PENDING_CAPACITY`（64）、节流表上限 `THROTTLE_CAPACITY`（128），超出按最旧淘汰。

**当前 payload 事实**（不含消息正文和原始会话 id）：

```json
{
  "provider": "qq",
  "account_id": "102000000",
  "peer": "3f9a1c0b7d2e",
  "error_code": "CHANNEL_REPLY_WINDOW_EXPIRED",
  "thread_id": "thread-abc"
}
```

- `peer`：`sha256("provider:account:peer")` 的前 `PEER_DIGEST_HEX_CHARS`（12）位十六进制，只用于前端提醒去重。
- `thread_id`：可选，该会话当前路由到的对话；没有路由时省略。
- **典型监听方**：`src/features/remote-control/useChannelDeliveryNotice.ts`（经 `useRemoteControlHostEvents` 挂在 `AppLayout`），转成 `warning` 提醒，id 为 `channel-delivery-notice:<peer>:<code>`，30 秒自动消失；有 `thread_id` 时提供「打开对话」。
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::CHANNEL_DELIVERY_NOTICE` ↔ 生成的 `HOST_EVENT.CHANNEL_DELIVERY_NOTICE`（需重跑 `codegen_ipc_constants`）。payload 类型目前在 `src/platform/events.ts::ChannelDeliveryNoticeEvent` 手写，与 Rust `DeliveryNotice` 字段一致。

### 2.46 `fs_watch_changed`

- **来源**：宿主 `src-tauri/src/fs_watch/`（0.4.5 任务 34-4）。前端经命令 `fs_watch_track_roots(roots)` 登记本窗口当前活跃工作区的根（单项目根或联调组成员根），宿主用 `notify` 递归监听，`worker.rs` 在独立线程里去抖合并后发出。
- **发送方式**：`emit_to(窗口 label)`，只发给登记该根的窗口，不广播。
- **去抖**：静默 `DEBOUNCE_WINDOW`（200ms）后出批，持续有事件时最长 `MAX_BATCH_LATENCY`（600ms）也会出批。
- **忽略**：根目录 `.gitignore` 与 `.git/info/exclude`，外加固定的 `.git`、`node_modules`、`target*`。被忽略目录内部的变化直接丢弃；被忽略条目自身的增删只刷新父目录，不置 `tracked_changed`。规则文件变化时重新加载。
  - 例外：**只因规则**被忽略的目录（如 `dist/`、`build/`、`out/`，路径上没有固定目录）里，已有文件的**内容修改**会进 `changed_files`，但不进 `dirs` / `removed`、不置 `tracked_changed`。这些目录里的新增 / 删除 / 改名仍丢弃（构建时成批出现，放开会让文件树反复重读）。路径上只要有 `.git`、`node_modules`、`target*`，内容修改也照旧整条丢弃。
- **上限与降级**：每窗口 `MAX_ROOTS_PER_WINDOW`（8）、全局 `MAX_ROOTS_TOTAL`（16），超出、越界、不存在或启动失败的根放进命令返回的 `skipped`，前端对这些根照原方式刷新。监听出错时推一条 `stopped: true` 后该根停止，宿主不崩溃。
- **开关**：用户设置 `files.fsWatch.enabled`（默认开）关闭时前端以空列表登记，宿主释放该窗口全部监听；宿主 kill switch 为常量 `FS_WATCH_HOST_ENABLED` 与环境变量 `STABLEDGE_DISABLE_FS_WATCH=1`，关闭后命令返回 `enabled: false`、不建任何监听。两者关闭时行为与 34-3 一致。
- **窗口销毁**：`app_lifecycle/run_events.rs` 在 `Destroyed` 时调 `fs_watch::forget_window` 释放该窗口的监听。

**当前 payload 事实**（`FsWatchChangedPayload`，`src-tauri/src/fs_watch/types.rs`）：

```json
{
  "root": "D:\\ws\\app",
  "dirs": ["D:\\ws\\app\\src"],
  "removed": ["D:\\ws\\app\\src\\old.ts"],
  "overflow": false,
  "tracked_changed": true,
  "stopped": false,
  "changed_files": ["D:\\ws\\app\\src\\index.html", "D:\\ws\\app\\src\\old.ts"],
  "changed_files_overflow": false
}
```

- `root`：原样回传前端登记时的字符串。
- `dirs`：子项有增删改名的目录，前端只重读这些目录的直接子项；只改文件内容时为空。
- `removed`：已不存在的路径，前端从缓存里丢掉整棵子树。
- `overflow`：一批超过 `MAX_DIRS_PER_BATCH`（200）个目录、系统要求重扫或根本身被删；`dirs` 不完整，前端整树校准一次。
- `tracked_changed`：有未被忽略的条目变化。宿主先作废该根的 `git_status::status_cache`，前端再刷新 git 状态。
- `stopped`：该根监听已因出错停止，前端整树校准一次并回到原有刷新方式。
- `changed_files`（新增）：本批去抖窗口内变化过的**文件**，绝对路径、写法与 `dirs` / `removed` 相同（Windows 为反斜杠，前缀同登记的根）；去重、按路径排序，最多 `MAX_CHANGED_FILES_PER_BATCH`（200）条。包含未忽略条目的增删改名与内容修改、被忽略条目自身的增删改名，以及规则忽略目录里的内容修改；不含目录自身的事件。已删除的文件同时出现在 `removed` 里。编辑器 / 预览用它判断打开的文件要不要重载。
- `changed_files_overflow`（新增）：为真时 `changed_files` 不完整（超过上限被截断、系统要求重扫或根本身被删 / 改名），前端应把该根下打开的文件都当作可能变了（比对磁盘内容或 mtime 后再重载）。与 `overflow` 独立：只是文件多、目录少时 `overflow` 仍为假。
- 两个新字段是增量添加，原有字段语义不变，只看旧字段的前端照常工作。注意：规则忽略目录里只有内容修改时，会出现 `dirs` / `removed` 为空、`tracked_changed` 为假、只有 `changed_files` 非空的批。
- **典型监听方**：`src/features/fs-watch/fsWatchTracker.ts`（经 `useTreeRootWatch` 挂在 `useTreeReloadState`，项目文件面板与联调组文件列共用）。
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::FS_WATCH_CHANGED` ↔ 生成的 `HOST_EVENT.FS_WATCH_CHANGED`；payload 经 specta 生成到 `src/generated/commands.ts`（需重跑 `codegen:ipc` 与 `codegen:commands`）。

### 2.47 插件 bridge 事件 `host.theme_changed`

这个事件不是 Tauri 事件，而是宿主前端通过 Workspace Bridge（postMessage）推给插件 iframe 的事件，登记在这里是为了说明 SDK 的自动行为。

- **来源**：`src/features/plugin-workspace/surface/PluginSurfaceHost.tsx` 在宿主明暗变化时调用 `handle.postEvent(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, …)`。Workspace、独立窗口、编辑器、顶栏、Studio 预览共用这个宿主组件。
- **payload**：`{ "theme": "light" | "dark", "vars"?: { [name: string]: string } }`。首帧取值也会放在 `ready()` 返回的 `host.theme` 里。`vars` 是用户自定义主题的 `--se-*` 变量表（`src/features/theme/store/usePluginSurfaceThemeVars.ts`）：从没用过主题时不带，用过之后一直带（退回官方主题时为空表）。
- **SDK 自动行为**：注入脚本（`src-tauri/src/plugin/workspace/sdk_theme_script.rs`，由 `sdk_script.rs` 拼入）在 `ready()` 返回以及每次收到本事件时，把取值写到 `document.documentElement.dataset.theme` 和 `style.colorScheme`，未知值忽略；带 `vars` 时把 `--se-` 开头、取值为字符串的项写到 `<html>` 行内样式，并移除上次写过、这次没有的项，不带 `vars` 时不动。manifest 声明 `ui.theme: "none"` 时同样会同步，只是不注入主题样式表。
- **配套资源**：`ui.theme` 为 `"host"`（默认）时，入口 HTML 的 `</head>` 前注入 `<link rel="stylesheet" href="__stabledge_theme.css">`，暗色变量挂在 `:root[data-theme="dark"]` 上，因此只靠上面的 `data-theme` 同步就能切换明暗。见 `docs/plugin-developer/ui-theming.md`。
- 名称常量真相源：`plugin/protocol/v2/workspace-bridge.registry.json` 的 `events` 和 `hostAssets`，生成为 `PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED`（`src/generated/pluginWorkspaceProtocol.ts`）和 Rust 侧的 `HOST_THEME_CHANGED`（`src-tauri/src/plugin/generated_workspace_protocol.rs`）。

### 2.48 `inbox_changed`

- **来源**：宿主 `src-tauri/src/sync/events.rs::recorded`（0.4.5 @同事 H2）。`collab` 同步域没有拉取器（UB pull 返回 405 / 5629），推送通道或响应头带来的 `collab` 版本号前进时，调度器记为 `Recorded`，`SyncService::hint` 随后先发一条 `sync_domain_updated{domain:"collab", revision}`，再发本事件，同时把 `notifications` 域交给调度器按该 collab 提示的来源排期补拉（推送变更去抖后随机等待 ≤ `PUSH_JITTER_MAX_MS`，hello / 重连 / 对账 ≤ `PULL_JITTER_MAX_MS`，本机触发只合并 `LOCAL_HINT_COALESCE_MS`；`src-tauri/src/sync/hint_batch.rs`，UB 口径：collab 变化 → pull notifications；宿主从不 pull collab）。版本号没前进时既不发事件也不补拉。其他无拉取器的域不发本事件。
- **发送方式**：全窗口广播（`app.emit`），best-effort，失败只记 warn。
- **payload**（`InboxChangedPayload`，`src-tauri/src/sync/types.rs`）：

```json
{ "source_kind": "collab", "thread_key": null }
```

- `source_kind`：变化来源，目前只有 `collab`（同事转发 / 收件箱）。
- `thread_key`：为空表示整箱重读；预留给本机写入后的单会话刷新。
- **典型监听方（原计划）**：同事转发收件箱与 IM 窗（F1b 前端），收到后重新调 `colleague_share_list`；实际现状见下一行。
- **现状（0.4.5）**：宿主发出的事件名是 `inbox_changed`。前端 `src/features/inbox/core/constants.ts::INBOX_CHANGED_EVENT` 的值是 `"inbox:changed"`（见 §6.1），和宿主对不上；前端目前没有监听宿主的这个事件（`COLLAB_INBOX_CHANGED_EVENT` 与生成的 `HOST_EVENT.INBOX_CHANGED` 都没有被 listen）。0.4.7 由 `messaging_changed` 统一取代，见 `docs/messaging/events-errors.md`。
- 名称常量真相源：`src-tauri/src/ipc/constants/collab_events.rs::INBOX_CHANGED`（经 `events` 重导出）↔ 生成的 `HOST_EVENT.INBOX_CHANGED`；前端对照常量 `COLLAB_INBOX_CHANGED_EVENT`（`src/features/collab/colleague-share/protocol.ts`）。payload 经 specta 生成到 `src/generated/commands.ts`（需重跑 `codegen:ipc` 与 `codegen:commands`）。

### 2.49 `agent_thread_idle`

- **来源**：宿主 `src-tauri/src/commands/agent/stream_release.rs::release_and_announce`。前端收到终止帧就清掉了 `streamingByThread`，可宿主要等 `agent_send_message` 收尾后才注销流槽，这段窗口里再发会被 `AGENT_THREAD_STREAM_ACTIVE` 拒掉；本事件告诉发送方「流槽已经注销，可以立即重投」。
- **触发条件**：只在 `StreamRegistry::remove_if_session` 返回 `true`（确实注销了本轮 session）时发。覆盖正常收尾、发流前的早退分支（`quota_request_id` 非法、配额 begin 失败）与 `StreamGuard` 的 Drop 兜底（future 被丢弃、panic）；Q-286-3 起还有**僵尸槽强制回收**：新一轮注册撞上判定为已死或僵死的旧槽时，`stream_reclaim.rs::reclaim_slot` 按旧 session 注销并发本事件（判活规则见 `docs/error-codes.md` §3 `AGENT_THREAD_STREAM_ACTIVE`），紧接着新一轮登记，所以监听方收到后马上查 `agent_active_streams` 可能已看到新流。同一 session 只注销一次，所以同一轮最多发一次；槽位已被更新的 session 占住时不发。写锁在广播前已释放，除上面的强制回收外，监听方收到后立刻查 `agent_active_streams` 一定看不到这条对话。
- **发送方式**：全窗口广播（`app.emit`），best-effort，失败只记 warn。
- **接收范围**：由 capability 约束，宿主侧不另做过滤。当前 `capabilities/default.json` 的 `core:default` 也覆盖插件窗口，它们有 event listen 权限，收窄由桌面端 capability 改造负责。不用 `emit_filter` / `emit_to` 的原因是：tauri 2.10.3 的 `match_any_or_filter` 判断的是 listener 注册时的 target 而不是接收窗口，按 Any 注册的 listener 会一律放行，过滤形同虚设。payload 只有 thread_id 与时间戳、不含正文，暴露面不超过 `agent_stream` 等已有的全窗口广播。
- **payload**（`ThreadIdlePayload`，`src-tauri/src/ipc/payloads.rs`）：

```json
{ "thread_id": "thread-xxx", "released_at_ms": 1730000000000 }
```

- `thread_id`：注销流槽的对话。
- `released_at_ms`：注销时刻（Unix 毫秒），宿主进程内严格递增（时钟回拨或同一毫秒多次注销也不重复）；前端按对话记水位，不比水位新的事件丢弃。
- **监听方**：`src/stores/chatActions/threadIdleSignal.ts`（每个窗口懒订阅一次）。预发送队列（`queueDispatch`）、来信与问题回传（`peer-inbox/deliveryLoop`）、后台子代理结论（`backgroundSubagentPoller`）、任务派发（`issues/issueDeliverer`）被拒或预判 Host 忙后调 `waitForThreadIdle(threadId, 兜底间隔, 水位)`：收到该对话的事件立即重投，否则按各自兜底间隔（均为 3s）轮询。调用方在判忙 / 发送之前取水位，事件早于等待到达也不会漏。
- 名称常量真相源：`src-tauri/src/ipc/constants/thread_events.rs::AGENT_THREAD_IDLE` ↔ 生成的 `HOST_EVENT.AGENT_THREAD_IDLE`（`src/generated/ipc_constants.ts`）/ `HOST_EVENT_AGENT_THREAD_IDLE`（`python/app/ipc/generated_constants.py`）；前端装配 `EVENT.HOST.AGENT_THREAD_IDLE`（`src/platform/threadEvents.ts`）。payload 经 specta 生成到 `src/generated/commands.ts::ThreadIdlePayload`（需重跑 `codegen:ipc` 与 `codegen:commands`）。

### 2.50 插件 Worker 宿主通知 `control.turn_end`（Q319）

这不是 Tauri 事件，而是宿主以 `origin = host` 调插件 Worker 的宿主专用方法；登记在这里是为了说明触发时机。前端不感知、sidecar 不感知。

- **来源**：`src-tauri/src/commands/agent/stream_turn_end.rs::TurnEndNotice`（`agent_send_message` 主流在 `end_log.finish` 之后发；headless 轮次在 `collect_reply` 返回后发；两者 Drop 时按 `error` 兜底）→ `src-tauri/src/plugin_worker/control/notify.rs::spawn_turn_end`。
- **收方**：本轮（同一 `thread_id` + `stream_id`）经 Agent 网关调用过的插件 Worker 中，manifest `workers[].host_only_methods` 声明了 `control.turn_end` 的那些。没声明的不发。
- **发送方式**：后台任务逐个调用，只发给已在运行、已握手的 Worker 进程（`HostWorkerBroker::invoke_if_running`，不拉起进程、不改运行态记录），超时 2000ms，不重试，失败只记 debug。同一轮的登记只能取一次，正常收尾与 Drop 兜底不会重复发。
- **input**：`{ "reason": "completed" | "cancelled" | "error" }`；`context.thread_id` / `context.stream_id` 标明哪一轮。
- 方法名常量：`src-tauri/src/plugin_worker/control/mod.rs::METHOD_TURN_END`。

### 2.51 指示条事件 `browser_tab_agent_acting_started` / `_step` / `_ended`

Agent 以 `browser` 工具 `target="user"` 操作编辑区内嵌浏览器标签时，前端指示条靠这三个事件显示「Agent 正在操作 / 正在做哪一步 / 已结束」。

- **来源**：宿主 `src-tauri/src/agent_browser/user_tab/events.rs`（簿记在 `user_tab/acting.rs::ActingBook`，按 tab 记租约）。
  - `started`：本轮对该标签的第一次写动作（`run_user_write` → `begin_step`）。同时开始监听该标签的用户输入（`user_tab/input_watch.rs`）。
  - `step`：每次写动作执行前发一次（包括第一次，紧跟在 started 后面）。
  - `ended`：本轮结束时（`commands/agent/stream_turn_end.rs::TurnEndNotice::fire`，正常完成发 `done`，出错、取消或 Drop 兜底发 `error`；覆盖 `agent_send_message` 主流和 headless 轮次）、用户点停止时（`browser_tab_agent_stop`，发 `stopped`）、用户在页面内亲手点击或按键时（发 `took_over`）。一个租约只发一次 ended。
  - 子代理（browser scope `subagent-*`）的租约随任一父轮次的开始和结束一起处理。停止或接手后，该标签的写动作返回 `AGENT_STOPPED_BY_USER` / `USER_TOOK_OVER`，直到同一对话开始新一轮（`TurnEndNotice::new` → `on_turn_start`）。
- **发送方式**：`app.emit_to(MAIN, ...)`，只发主窗口；best-effort，失败只记 warn。
- **payload**（真相源 `src-tauri/src/ipc/payloads.rs`）：不含页面内容、输入文本、脚本或 URL。

```json
// BrowserTabAgentActingStartedPayload
{ "tab_id": "tab-xxx", "thread_id": "thread-xxx" }
// BrowserTabAgentActingStepPayload；step ∈ click / type / press_key / js / navigate / scroll（i18n key：editor.browserAgent.step.<step>）
{ "tab_id": "tab-xxx", "thread_id": "thread-xxx", "step": "click" }
// BrowserTabAgentActingEndedPayload；reason ∈ done / error / stopped / took_over
{ "tab_id": "tab-xxx", "thread_id": "thread-xxx", "reason": "took_over" }
```

- **监听方**：`src/stores/browserAgentActingStore.ts`（只放状态和 action：`onStarted` / `onStep` / `onEnded` / `stop(tabId)` / `dismiss(tabId)`）；订阅由指示条组件在挂载时做（组件不在本次改动里）。停止入口是命令 `browser_tab_agent_stop(tab_id) -> bool`（`CMD.BROWSER_TAB_AGENT_STOP`）。
- 名称常量真相源：`src-tauri/src/ipc/constants/browser_acting_events.rs`（`ALL` 由 `codegen_ipc::host_events` 并入 `HOST_EVENT`）↔ 生成的 `HOST_EVENT.BROWSER_TAB_AGENT_ACTING_*`（`src/generated/ipc_constants.ts`）；前端装配 `EVENT.HOST.BROWSER_TAB_AGENT_ACTING_*`（`src/platform/browserActingEvents.ts`）。payload 经 specta 生成到 `src/generated/commands.ts`（需重跑 `codegen:ipc` 与 `codegen:commands`）。

### 2.52 `auth_session_invalidated`（内测问题 0077）

- **来源**：宿主 `src-tauri/src/credentials/invalidated_event.rs::emit`，由同步长连接的回调 `sync/push/password_changed.rs::broker_invalidator` 触发。
- **触发时机**：同步长连接收到 `bye{reason:"token_revoked", revoke_reason:"password_changed"}`（用户在别处改密或被管理员重置密码，服务端已撤销本机令牌）。宿主不刷新、不重连，先把当前登录上下文标记为失效（`CredentialBroker::invalidate_session`），标记成功才广播；同一登录上下文只发一次。`revoke_reason` 缺失或取值未登记时仍走旧的 `token_revoked` 逻辑（见 `docs/error-codes.md` §11.2.1 `SYNC_PUSH_TOKEN_REVOKED`），不发本事件。
- **发送方式**：`app.emit(...)`，全窗口广播；best-effort，没有 AppHandle 或发送失败只记 warn。
- **payload**（真相源 `credentials/invalidated_event.rs::AuthSessionInvalidatedPayload`，specta 生成到 `src/generated/commands.ts`）：只有原因，不含 token / 会话 / 账号标识。`reason` 目前只有 `password_changed`（Rust `credentials::password_changed::REVOKE_REASON_PASSWORD_CHANGED`，前端 `SESSION_END_REASON.PASSWORD_CHANGED`）。

```json
// AuthSessionInvalidatedPayload
{ "reason": "password_changed" }
```

- **监听方**：`src/api/auth/AuthManagerRuntime.ts`。未登录或 `reason` 未登记时忽略（只记 info）；否则 `reportPasswordChanged("sync")`，进入与 4219 / 4220 相同的单飞登出（`src/features/auth/credentialSessionLogout.ts`：本地撤销、不通知服务端，不走 `store.logout()`），提示 `auth.error.passwordChanged`「密码已修改，请重新登录」。之后宿主租约一律返回带 `error=PASSWORD_CHANGED` 的 `CREDENTIAL_SESSION_INVALID`，前端和 Sidecar 从任何入口碰到也走同一个单飞。
- 名称常量真相源：`src-tauri/src/ipc/constants/auth_events.rs::AUTH_SESSION_INVALIDATED`（经 `events` 重导出；codegen 枚举源是该文件的 `ALL`，由 `codegen_ipc::host_events` 接在 `events::ALL` 之后）↔ 生成的 `HOST_EVENT.AUTH_SESSION_INVALIDATED`；前端装配 `EVENT.HOST.AUTH_SESSION_INVALIDATED`（`src/platform/authEvents.ts`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.53 `thread_schedule_changed`（对话定时）

- **来源**：宿主 `src-tauri/src/task_sched/thread/`（H1 / H2 落地发送点）：`/secure/schedule/create|delete`、命令 `thread_schedule_cancel` / `thread_schedule_delete` / `thread_schedule_set_paused`、调度 tick（单次跑完删行）、对话删除级联。重复定时不过期，只能手动取消 / 删除或随对话删除。
- **发送方式**：`app.emit(...)`，全窗口广播；best-effort，发送失败只记 warn。
- **作用域**：只带对话 id 与定时项 id，不含 prompt / 标题；前端按 `thread_id` 过滤后重新调 `thread_schedule_list` 取最新列表。
- **触发时机**：`reason` 取 `task_sched::thread::vocab::CHANGE_*`：`created`（确认卡批准登记）、`cancelled`（模型删除 / 用户取消）、`completed`（单次跑完删行；单次项暂停后过点恢复，记 skipped 并删行也用它）、`paused`（用户暂停）、`resumed`（用户恢复，从当前时刻重算 `next_due_at`）、`updated`（时区重算等改了 `next_due_at`）、`deleted`（用户在「对话定时」页删除：定时项连同它名下的运行记录一起删，还在 claimed / running 的那条留到结算；被删的运行记录不另发 `thread_schedule_run_changed`，前端收到 `deleted` 时按 `schedule_id` 从本地移除再重读）。
- **典型监听方**：对话页定时条与「定时任务」管理面板（F1 / F2）。

```ts
// ThreadScheduleChangedPayload（真相源 task_sched/thread/types.rs，specta 生成到 src/generated/commands.ts）
interface ThreadScheduleChangedPayload {
  thread_id: string;
  schedule_id: string;
  reason: string; // created | cancelled | completed | paused | resumed | updated | deleted
}
```

### 2.54 `thread_schedule_run_changed`（对话定时运行记录）

- **来源**：宿主 `src-tauri/src/task_sched/thread/`：tick 入队（`queued`）、`thread_schedule_claim`（`claimed`，认领成功即发；原对话已删或已隐藏时 `failed` + `THREAD_SCHEDULE_TARGET_MISSING`，命令同时报这个错误码）、`agent_send_message` 带 `schedule_run_id` 的定时轮单飞登记成功（`running`，租约与 `started_at` 从此刻重新计）、`thread_schedule_settle`（终态；幂等，已是终态的不再改写也不发事件；`cancelled` 不计未读；`released` 把还没发出的认领放回 `queued`，合法转移见 `docs/error-codes.md` §9.12）、tick 中断回收（`failed` + `THREAD_SCHEDULE_RUN_INTERRUPTED`：租约持有者不是本进程，或租约已过期——租约 = `THREAD_SCHEDULE_RUN_TIMEOUT_MINUTES`（30）+ `THREAD_SCHEDULE_CLAIM_LEASE_GRACE_MINUTES`（5）分钟；不重跑）、错过补跑（`delayed = true` 或 `skipped`；暂停期间错过的不补也不记，只有单次项过点恢复记一条未读 `skipped`）、`thread_schedule_mark_read`（`unread = false`）。
- **发送方式**：`app.emit(...)`，全窗口广播；**`status = queued` 兼作投递唤醒信号**（tick 入队与 `released` 放回都算）：各窗口收到后调 `thread_schedule_pending` 取本窗口可认领的运行，再 `thread_schedule_claim`，由宿主按 `Window` label 判定归属（与 `peer::inbox::window_may_deliver` 同一规则：运行跟着原对话当前所在的项目走，只有占用该项目的窗口能认领；无人占用时任何窗口都可以，靠认领的状态条件只成功一次）。没有窗口在线时运行保持 `queued`，下次窗口启动后经 `pending` 补读。认领 / 结算若改到了定时项的「上次运行」，同时发 §2.53（`reason = updated`）。认领时开跑晚于 `THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS` 的补标 `delayed`。
- **作用域**：不含 prompt、摘要与错误详情；详情走 `thread_schedule_runs_list`。
- **典型监听方**：投递执行器（F1，认领后以 `system_origin = scheduled_task` 发起轮次）、运行记录 / 未读角标（F2）。

```ts
// ThreadScheduleRunChangedPayload（真相源 task_sched/thread/types.rs）
interface ThreadScheduleRunChangedPayload {
  run_id: string;
  schedule_id: string;
  source_thread_id: string;
  exec_thread_id: string | null; // target = new_thread 时为新建对话；原对话被删后置空
  status: string; // queued | claimed | running | succeeded | failed | needs_attention | skipped | cancelled
  delayed: boolean; // 错过补跑（离线 ≤ THREAD_SCHEDULE_MISSED_MAX_AGE_DAYS）或晚于 THREAD_SCHEDULE_DELAYED_THRESHOLD_SECONDS
  unread: boolean;
}
```

- 名称常量真相源：`src-tauri/src/ipc/constants/thread_events.rs::THREAD_SCHEDULE_CHANGED` / `THREAD_SCHEDULE_RUN_CHANGED`（并入 `thread_events::ALL`，由 `codegen_ipc::host_events` 输出到 `HOST_EVENT`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.55 `auth_password_change_required` / `auth_password_change_cleared`（Q-91 首次登录强制改密）

- **背景**：UB 打开「首次登录强制改密」门禁且账号标志为真时，登录 / `op=me` / `op=refresh` 响应带 `must_change_password: true`，除 `change_password` / `refresh` / `logout` / `me` / `send_phone_code` 外的请求一律返回 HTTP 403 + 业务码 `4223`（`PASSWORD_CHANGE_REQUIRED`，见 `docs/error-codes.md` §40）。服务端开关只体现在是否下发这两种信号上，桌面不读、不缓存开关本身。
- **标志持有方**：宿主 `CredentialBroker` 的会话（`must_change_password`），经 `credential_session_install` 的 payload 写入、`credential_session_get` / `credential_company_switch` / `credential_session_refresh`（Q-91 改密后重新检查：强制 refresh，按响应重判标志）返回的 `CredentialSessionView.mustChangePassword` 原样回报，并随 keyring 会话（`AuthSession.mustChangePassword`，缺省按 false 读）落盘。开多个窗口或重新加载页面都以宿主为准，前端自己记的标志不作数。
- **触发时机**：
  - `auth_password_change_required`：宿主标志由 false 变为 true。来源（payload `source`）：`install`（安装的会话带标志）、`refresh`（宿主 `op=refresh` 响应 `must_change_password=true`）、`rejected`（任一宿主侧请求——UB 直连或经 DAB 转发——观察到 403 + 4223，判定见 `docs/error-codes.md` §40）。
  - `auth_password_change_cleared`：宿主标志由 true 变为 false，只由 UB 权威响应清除：`refresh`（`op=refresh` 响应 `must_change_password=false`，前端改密成功后触发宿主 refresh）或 `install`（重新安装的会话不带标志）。
  - 标志不变时不重复发送。
- **发送方式**：`app.emit(...)`，全窗口广播；best-effort，没有 AppHandle 或发送失败只记 warn。
- **作用域**：只带信号来源，不含 token / 会话 / 账号标识。`source` 只供日志与诊断，前端不应按它分支。
- **典型监听方**：前端认证 store（进入 / 退出不可关闭的强制改密页）。前端接线：`src/api/auth/AuthManagerRuntime.ts` 经 `listenHostEvent` 订阅两个事件（常量 `AUTH_HOST_EVENT.AUTH_PASSWORD_CHANGE_REQUIRED` / `AUTH_PASSWORD_CHANGE_CLEARED`，`src/platform/authEvents.ts`），转给 `src/api/auth/passwordChangeRequired.ts` 的 `reportPasswordChangeRequired(HOST_EVENT)` / `reportPasswordChangeCleared()`，由 `src/stores/authPasswordChange.ts` 的 `handleRequired` / `handleCleared` 处理：已登录时进入宿主模式改密页（`PASSWORD_CHANGE_MODE.HOST_SESSION`，主壳经 `selectShellAuthenticated` 隐藏主界面）；`cleared` 时退出宿主模式（提交中由提交流程收尾）。**这不是会话失效**：不得登出、不得清 keyring、不得走 refresh 重试，与 §2.52 `auth_session_invalidated` 区分。
- **emit 调用点**（`password_change_event::emit`，`source` 常量 `SOURCE_INSTALL` / `SOURCE_REFRESH` / `SOURCE_REJECTED`）：
  - `install`：`CredentialBroker::install_session` 安装的会话与当前标志不同（只在翻转时发）；
  - `refresh`：`broker/password_gate.rs::announce_refresh_flip`，续期（`renewal.rs::renew` 步骤 1 的 refresh，`ensure_lease` 与 `switch_company` 都经它）与 `credential_session_refresh`（`refresh_session`）提交后按响应翻转时发；
  - `rejected`：`CredentialBroker::mark_password_change_required`，由 `credentials/password_change_report.rs::rejected` / `mark`（企业 Skill、统一同步、协作分享、云盘、UB 待办同步）与 sync push 建流 403（`sync/push/password_gate.rs::broker_marker`）调用。
  - 发 `cleared` 时顺带调用 `sync::password_gate::on_password_change_cleared`：唤醒统一同步 worker 并以 `password_change_cleared` 重建推送。会话被撤销（revoke / 登出）时不发 `cleared`，由 `auth_session_invalidated` 收口。

```ts
// AuthPasswordChangePayload（真相源 src-tauri/src/credentials/password_change_event.rs，specta 生成到 src/generated/commands.ts）
interface AuthPasswordChangePayload {
  source: string; // install | refresh | rejected
}
```

- 名称常量真相源：`src-tauri/src/ipc/constants/auth_events.rs::AUTH_PASSWORD_CHANGE_REQUIRED` / `AUTH_PASSWORD_CHANGE_CLEARED`（经 `events` 重导出；codegen 枚举源是该文件的 `ALL`，由 `codegen_ipc::host_events` 接在 `events::ALL` 之后）↔ 生成的 `HOST_EVENT.AUTH_PASSWORD_CHANGE_REQUIRED` / `HOST_EVENT.AUTH_PASSWORD_CHANGE_CLEARED` 与 Python `HOST_EVENT_AUTH_PASSWORD_CHANGE_REQUIRED` / `HOST_EVENT_AUTH_PASSWORD_CHANGE_CLEARED`。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.56 插件 bridge 事件 `agent.lite.run` / `account.changed`（Q459）

与 §2.47 一样，这两个不是 Tauri 事件，而是宿主前端经 Workspace Bridge（postMessage）推给插件 iframe 的事件；插件用 `stabledgePlugin.events.on(name, listener)` 订阅，SDK 没有额外的自动行为。载荷类型见 `plugin/sdk/agentLite.ts`（`PluginAgentLiteRunEvent`、`PluginAccountChangedEvent`）。

- **`agent.lite.run`**：插件经 `agent.lite.send`（或兼容的 `agent.trigger`）发起的一轮的进度。只发给发起这一轮的那个界面实例，实例已关就丢弃；需要 `agent.lite` 权限。公共字段 `{ run_id, thread_id, phase }`，按 `phase` 带额外字段：`queued`、`started`、`stopped` 无额外字段；`delta` 带 `text`（上次以来新增的回复文本，宿主合并后按固定间隔推，间隔是常量，初值 100 ms）；`tool` 带 `tool_name`、`status`（`started` / `finished` / `failed`），不给参数和结果；`waiting` 带 `reason`（`approval` / `question`），不给内容，插件不能批、不能答；`completed` 带 `text`（本轮完整回复文本），取得到用量时带 `usage: { total_tokens }`；`failed` 和 `rejected`（排队后发出时被拒）带 `code`、`message`。
- **`account.changed`**：载荷 `{}`。额度数据刷新后推，插件自己再调 `account.*` 方法取；持有 `account.balance`、`account.usage.models`、`account.usage` 任意一项就收得到。
- **发送方**：宿主前端 bridge 处理器（Q459 宿主线实现，发送位置以实现提交为准）。
- 名称常量真相源：`plugin/protocol/v2/workspace-bridge.registry.json` 的 `events`，生成为 `PLUGIN_WORKSPACE_EVENT.AGENT_LITE_RUN` / `PLUGIN_WORKSPACE_EVENT.ACCOUNT_CHANGED`（`src/generated/pluginWorkspaceProtocol.ts`）和 Rust 侧的 `AGENT_LITE_RUN` / `ACCOUNT_CHANGED`（`src-tauri/src/plugin/generated_workspace_protocol.rs`）。改动后需重跑 `npm run codegen:plugin`。

### 2.57 窗口中继：`plugin_window_relay_request` / `plugin_window_relay_event`（Q459）

插件独立窗口、悬浮窗是独立 webview，发送引擎、对话与额度数据只在主窗口。窗口里的 `agent.lite.*`、`agent.trigger`、`account.*` 经宿主转给主窗口代发，信息条状态 `profile.set_status` 也经这条链路交主窗口写（插件平台 #3），这两条事件是这条链路的两段。设计见 `.scratch-review/q459/窗口中继设计-11-13.md`，实现在 `src-tauri/src/plugin/window/relay.rs`（判定规则在同目录 `relay_policy.rs`）。

- **`plugin_window_relay_request`**（宿主 → 主窗口）：窗口壳页调 `plugin_window_relay_invoke` 后，宿主按调用方 label 查插件窗口登记表、核对 `instance_id`、按窗口会话核授权（界面规则 + 授权表；`profile.set_status` 在 `relay_policy::DECLARATION_CHECKED_METHODS` 里，不核能力，由主窗口按宿主填的 `plugin_id` 核清单 `profile_items[]`），然后只 `emit_to("main")`。payload：`PluginWindowRelayRequestPayload { relay_id, plugin_id, workspace_id, instance_id, method, params, granted, user_activated }`。`plugin_id`、`workspace_id`、`granted` 都由宿主填写，插件无法伪造；没有窗口 label、token 和 nonce。主窗口用 `plugin_window_relay_main { op: "respond", relay_id, outcome }` 应答，宿主清洗后（错误码须是代码式字符串，只许字母数字和 `_ . -`；`details` 只留 `reason`、`host_error_code`、`field`，值另许方括号，如 `summon.skills[3]`，与前端 `AGENT_LITE_DETAIL_CODE_PATTERN` 一致）原样回给窗口。主窗口没装中继、已关、已重载或到时限仍不应答，命令返回 `PLUGIN_AGENT_LITE_UNAVAILABLE`。迟到的应答 `respond` 返回 `{ delivered: false }`，表示这个 `relay_id` 已作废、窗口已被告知失败；应答若是一轮已发出，主窗口要随即按 run id（send 的 `run_id`、trigger 的 `trigger_id`）停掉这一轮，不按对话停；`respond` 调用本身失败也同样处理（契约第 23 条）。宿主和前端日志都不打 `params`（里面有消息正文）。时限：`agent.lite.send`、`agent.trigger` 是 95 s（引擎受理上限 90 s 加 5 s 余量），其余方法 25 s。
- **`plugin_window_relay_event`**（宿主 → 插件窗口）：主窗口用 `plugin_window_relay_main { op: "emit", event, instance_id?, payload? }` 回推。`agent.lite.run` 必须带 `instance_id`，只 `emit_to` 那一个窗口，且该窗口会话仍持有 `agent.lite`；`account.changed` 不带 `instance_id`，投给持有任一 `account.*` 的全部插件窗口，载荷固定是 `{}`。窗口已关或没有授权就丢弃，命令返回 `{ delivered: false }`。payload：`PluginWindowRelayEventPayload { instance_id, event, payload }`。窗口壳页经 `plugin_window_listen` 订阅（已在白名单里），再按 `instance_id` 转成 §2.56 的 bridge 事件推给 iframe。
- **主窗口就绪**：主窗口装好中继时调 `op: "ready"`（返回新的 `epoch`），卸下时调 `op: "offline", epoch`；只有当前 `epoch` 的 `offline` 生效，迟到的旧 `offline` 不会把新装好的中继卸掉。`ready` 和主窗口销毁都会让挂起的请求立即以「主窗口不可用」结束。
- **前端**：两端在 `src/features/plugin-window/relay/`。主窗口端由 `useWorkspacePluginWindowBridge` 只在 main 装（`relayMainHost.ts`：先订阅再报 `ready`，卸下与 `pagehide` 报 `offline`）；按方法找 `registerPluginWindowRelayHandler` 登记的处理器（`agent.lite.*` / `agent.trigger` 由 `relayAgentHandler.ts` 转给 bridge 线的 `handleAgentBridgeMethod`，`account.*` 由账号线用 `createRelayAccountHandler` 登记，`profile.set_status` 由 `plugin-pages/profileStatus.ts` 的 `installProfileStatusHandler` 登记，与主窗口里的界面共用一份限流），没登记的方法回 `PLUGIN_AGENT_LITE_UNAVAILABLE`。处理器只认载荷里宿主给的 `granted`、`user_activated` 与身份，`surfaceKind` 固定 `window`。`agent.lite.run` 的事件出口在主窗口里找不到实例时调 `relayRunEventToPluginWindow`（只认发起过中继的窗口实例），`account.changed` 调 `relayAccountChangedToPluginWindows`。壳页端 `relayShellClient.ts`：`user_activated` 取入口按浏览器激活状态改写后的值；`profile.set_status` 在壳页的 surface router 上由 `relayProfileStatus.ts` 登记并转中继。
- **调用方限制**：`plugin_window_relay_invoke` 在插件窗口壳页白名单里，只接受插件窗口 label；`plugin_window_relay_main` 在 `SURFACE_ONLY_COMMANDS` 里，实现里还要求 label 必须是 `main`。
- 类型：生成的 `PluginWindowRelayRequestPayload` / `PluginWindowRelayEventPayload`（源头 `src-tauri/src/plugin/window/relay_types.rs`）。名称常量真相源：`src-tauri/src/ipc/constants/plugin_window_events.rs::PLUGIN_WINDOW_RELAY_REQUEST` / `PLUGIN_WINDOW_RELAY_EVENT`（经 `events` 重导出；codegen 枚举源是该文件的 `RELAY_ALL`，由 `codegen_ipc::host_events` 接在 `events::ALL` 之后）↔ 生成的 `HOST_EVENT.PLUGIN_WINDOW_RELAY_REQUEST` / `HOST_EVENT.PLUGIN_WINDOW_RELAY_EVENT`。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.58 Worker 运行状态：`plugin_worker_lifecycle_changed`（插件平台 #10b）

插件界面要知道本插件 Worker 是不是在跑、刚刚是否失败。宿主把 Worker 运行状态的变化推给插件界面，bridge 事件名是 `worker.lifecycle_changed`（§2.56），载荷 `{ worker_id, state, error_code }`，不带插件身份，不需要申请能力。

- **来源**：`plugin_worker/broker/validation.rs::record_runtime_state` 是运行状态（`plugin_worker_runtime` 表）唯一的写入口，写库后调 `plugin_worker::lifecycle_notify::notify`。同一（插件、版本、Worker）在 500 ms（`lifecycle_notify::COALESCE`）内只推最后一次。`error_code` 只保留首个 `:` 前的错误码，不带 stderr 等细节。`state` 取值见 `WorkerLifecycleState`，目前会出现 `starting`、`ready`、`failed_transient`、`quarantined`、`stopping`、`installed_disabled`。调用被 `worker.cancel` 中止时记一笔 `failed_transient` / `PLUGIN_WORKER_CANCELLED`。隔离码带 stderr 细节，按裸码判成 `quarantined`。
- **不推的情形**：带 `service_id` 的全局服务调用、`only_if_running` 的宿主通知类调用、安装后停进程（`stop_plugin_workers_after_install`，界面随新包重载）、切账号清会话（`clear_sessions`，界面和 `user_root` 一起换）。Worker 进程在两次调用之间退出，要到下一次调用才发现。
- **主窗口**：宿主事件 `plugin_worker_lifecycle_changed` 只 `emit_to("main")`，payload 是 `WorkerLifecycleChange { plugin_id, plugin_version, worker_id, state, error_code }`。`src/features/plugin-pages/workerLifecycleRelay.ts`（由 `usePluginSurfaceController` 装）把它转给主窗口里同插件的全部界面实例：侧栏、整页、顶栏、编辑器。
- **插件窗口**：不经主窗口，宿主由 `plugin/window/relay_worker.rs` 直接按 §2.57 的 `plugin_window_relay_event` 投给同插件、壳页会话还在、没在关闭的窗口。壳页原有转发不用改。
- 名称常量真相源：`plugin/protocol/v1/registry.json` 的 `events`。生成物是 `generated_protocol::events::PLUGIN_WORKER_LIFECYCLE_CHANGED` 和 `PLUGIN_EVENT.PLUGIN_WORKER_LIFECYCLE_CHANGED`，改动后需重跑 `codegen:plugin`。

### 2.59 Worker 进度：`plugin_worker_progress` / `worker.progress`（0.4.5）

Worker 在一次 `worker.invoke` 的处理过程中用 `context.progress(value, message?)`（Worker SDK）报进度，宿主把它转成 bridge 事件 `worker.progress` 推给**发起这次调用的那个界面实例**，载荷 `{ request_id, worker_id, progress, message }`，`message` 缺省为 `null`，不带插件身份，不需要申请能力。`request_id` 是 broker 的 request_id，等于界面 `worker.invokeCancelable` 的 client_request_id，**不是** Worker 看到的 JSON-RPC id（rpc 层每次调用新生成的 UUID）。界面按它过滤自己关心的那次调用。

- **Worker 侧帧**：`{"jsonrpc":"2.0","method":"worker.progress","params":{"request_id":<本次 worker.invoke 的 JSON-RPC id>,"progress":0..1,"message":"…"}}`，不带 `id`。`params.request_id` 必须等于当前请求的 id（字符串比较，integer 型按不匹配丢弃）；`progress` 必须是有限数且在 [0,1]；`message` 可缺省、≤1024 字符；`params` 不得有多余字段；整帧 ≤ 登记册 `maxPayloadBytes`（65536）。帧格式与上限的真相源是 `plugin/protocol/worker-v2/registry.json` 的 `notifications`，宿主从生成物 `generated_worker_protocol::REGISTRY_JSON` 读上限。
- **非法帧只丢弃**：不合法、认不出归属的帧一律只记 `tracing::debug!`（不带 message 正文），不报错、不让本次调用失败、不终止进程、不计崩溃预算；其它 method 的通知帧维持原来的丢弃行为。握手 / health 等没有 `host_context` 的帧直接丢弃。进度帧不延长调用超时，不改变取消逻辑。
- **谁能收**：只有 `caller.origin == Surface` 且 `caller.workspace_instance_id` 有值的顶层插件 Worker 调用。Agent / Channel / Event / Trigger / Host、顶栏（无实例）不收；全局服务进程（`GlobalWorkerManager::invoke`，`allow_service = false` 且 `caller.worker_id` 被改写成 `service:<id>`）的进度本版不转发，嵌套的服务调用因此也不会借外层调用的上下文误发。
- **限频**：每次调用（同一进程同一时刻只有一次在途调用）每 100 ms（`plugin_worker/progress.rs::PROGRESS_INTERVAL`）最多投 1 条，窗口内多出的丢弃并计数，下一条放行时用 debug 日志带上丢弃数（不进载荷）。不保证最后一条送达。
- **进度上下文的通道**：broker `invoke_inner` 用 tokio task-local（`plugin_worker/progress.rs::scoped`）把本次调用的 `{ broker request_id, plugin_id, worker_id, instance_id }` 挂到调用 future 上，`global_worker/manager/rpc.rs::exchange_inner` 读到通知帧时在同一 task 里取回；限频状态也在这个 scope 里，随调用结束丢弃。帧校验与登记册上限在 `plugin_worker/progress/frame.rs`，路由、限频在 `plugin_worker/progress.rs`，出口用 `attach_sink` 由 `state/emitter_init.rs` 注入。
- **主窗口**：宿主事件 `plugin_worker_progress` 只 `emit_to("main")`，payload 是 `WorkerProgress { request_id, plugin_id, worker_id, instance_id, progress, message }`。`src/features/plugin-pages/workerProgressRelay.ts`（由 `usePluginSurfaceController` 装）只投 `instance_id` 匹配的那个界面实例；按实例而不是 pluginId 投递，所以工作室预览（登记表键是 `studio-preview:<instanceId>`）也能收到自己发起的调用的进度。实例已关就丢弃，不广播、不补发。
- **插件窗口**：不经主窗口，宿主由 `plugin/window/relay_worker.rs::forward_progress` 按 §2.57 的 `plugin_window_relay_event` 只投 `instance_id` 匹配且没在关闭的窗口会话，事件名用生成的 `WORKER_PROGRESS`；壳页与 iframe SDK 不按事件名过滤，不用改。
- 名称常量真相源：宿主事件在 `plugin/protocol/v1/registry.json` 的 `events`（生成 `generated_protocol::events::PLUGIN_WORKER_PROGRESS`、`PLUGIN_EVENT.PLUGIN_WORKER_PROGRESS`），bridge 事件在 `plugin/protocol/v2/workspace-bridge.registry.json` 的 `events`（生成 `generated_workspace_protocol::events::WORKER_PROGRESS`、`PLUGIN_WORKSPACE_EVENT.WORKER_PROGRESS`）。改动后需重跑 `codegen:plugin`。界面载荷类型见 `plugin/sdk/workspace.ts::PluginWorkerProgressEvent`。

### 2.60 `voice_input_event`（0.4.5 输入框听写）

连续听写会话的状态事件。宿主 `commands/voice_input/engine/emit.rs` 统一发出，广播给所有窗口。payload 是 `VoiceInputEvent { sessionId, kind, text, level, elapsedMs, code, segment, remainingMs }`，用 `kind`（`VoiceInputEventKind`，snake_case）区分。**事件里没有录音内容**：`text` 只会是转写结果或错误说明。

一次会话麦克风一直开着，按停顿切成多段，每段单独转写（转写时下一段照常录，不丢音）：`ready` → `level`… →（每段）`transcribing` → `final` / `segment_failed` → … → `finishing` → 剩下的 `final` → `ended`，或中途 `cancelled` / `error`。段号 `segment` 从 0 起递增，`final` / `segment_failed` 严格按段号顺序发出。

| `kind` | 含义 | 其它字段 |
|---|---|---|
| `ready` | 麦克风已就绪，开始听 | — |
| `level` | 电平，约 50 ms 一帧 | `level` 归一到 0~1；`elapsedMs` 是整个会话已录时长 |
| `transcribing` | 切出了第 `segment` 段，正在转写；阶段变了就再发一条 | `segment`；`code` 是转写阶段：空 = 刚切出（排队等并发名额），`UPLOADING` = 正在上传，`WAITING` = 已提交排队中，`PROCESSING` = 服务端已开始识别 |
| `final` | 第 `segment` 段的转写结果。前端插在输入框当前光标处，空结果或只有标点时静默跳过；发送仍由用户确认 | `segment`、`text`；`code` 说明这段为什么切出：空 = 用户点了停止（或自动结束时收尾），`AUTO_STOP` = 说完停顿自动切段，`MAX_DURATION` = 到了单段时长上限强制切段 |
| `segment_failed` | 第 `segment` 段转写失败，**听写继续** | `segment`、`code`（`VOICE_ASR_*` 等）/ `text` |
| `countdown` | 快自动结束了：空闲退出前 10 秒、整场上限前 1 分钟起每整秒发一条；又有人说话 / 打字时发一条 `remainingMs` 为空的表示清掉 | `code`：`IDLE` = 太久没说话，`SESSION_LIMIT` = 到整场时长上限；`remainingMs` |
| `finishing` | 不再收音，等剩下的段转完 | `code`：空 = 用户停止，`IDLE` / `SESSION_LIMIT` = 自动结束 |
| `ended` / `cancelled` | 会话正常结束（所有段都已出结果）/ 被取消（没转完的段丢掉，之后不再发该会话的任何事件） | `ended` 的 `code` 同 `finishing` |
| `error` | 会话出错结束：麦克风故障（先把正在说的段切出转完）、开麦 5 秒收不到音频帧（`VOICE_INPUT_NO_AUDIO`）、整场没有说话声（`VOICE_INPUT_NO_SPEECH`） | `code` / `text` |

- 断句与退出规则（阈值都是 `contracts.rs` 常量）：连续有声 200 ms 才算开口；说完停顿 `autoStopSilenceMs`（设置里 1–5 秒，默认 3 秒）切一段；单段上限 60 秒与模型 `max_duration_seconds` 取小；每段前留 300 ms；说话不足 300 ms 的段丢弃；同时最多 2 段在转写；最后一次说话或打字后 60 秒退出；整场 10 分钟上限。
- `voice_input_activity`（无参、无事件）：听写中用户在输入框打字时前端节流调用，重置空闲退出计时。没有会话时返回 false。
- 听写经公共 `asr_client` 交给 DAB 异步转写（模式 `text`），没有流式中间结果。唤醒词与命令词在 0.4.7 再做，届时再加 `kind`。
- `voice_input_start` 开麦前先查能力声明；不可用时命令直接返回 `VOICE_ASR_*` 错误，不会发任何事件。每段等结果最多 90 秒，超时该段报 `segment_failed`（`VOICE_ASR_TIMEOUT`）。
- 前端的听写可用性另走 `voice_asr_capability` 命令（不是事件），只看能力声明的 `enabled`，个人用户同样可用。
- 0.4.5 听写准出前还没满足的条件（第⑥笔收口时逐项勾掉）：① 桌面会话跑 `codegen:commands` / `codegen:ipc` / `loc:refresh` 和全量门禁（写代码的会话按规则不编译、不跑测试）；② 在 staging 上与 DAB `/asr` 实连：上传、排队、轮询、排队中取消、超时；③ 实机过一遍：无麦克风、系统禁用麦克风、个人账号、企业账号、断网、服务端关闭转写时设置页显示原因；④ 除 zh-CN 外 14 种语言的文案由人过目。
- 冷启动不补读。听写会话的生命周期很短，前端在 `voice_input_start` 之前就开始 `listen`。
- 名称常量：`ipc::constants::events::VOICE_INPUT_EVENT`，需重跑 `codegen:ipc`。错误码见 `error-codes.md`「语音输入」。

### 2.61 `thread_access_scope_changed`（0.4.5 对话访问范围）

某个对话的文件访问范围覆盖在宿主变化（revision +1）。全局值（设置 › Agent › 文件访问范围，`user_config.access_scope`）变化**不**发这个事件，前端照旧从用户配置读。

- **来源**：宿主 `src-tauri/src/thread_access_scope/write.rs`，唯一写入口。命令 `thread_access_scope_set`（对话里的快捷开关）、`thread_access_scope_inherit`（分叉）、对话删除收尾（`commands/storage/thread_worktree.rs::settle_on_delete`）。
- **发送方式**：`app.emit(...)`，全窗口广播；在写锁内投递，接收方看到的 `revision` 严格递增。状态没变（设的值与现状相同）不发。
- **作用域**：只带对话 id 与取值，不含路径。
- **触发时机**：`reason` ∈ `set`（用户改了这个对话）/ `inherited`（分叉出的新对话照抄来源，或抄不成时被固定成受限）/ `thread_deleted`（对话删除，覆盖行随之删掉）。
- **典型监听方**：前端镜像 `threadAccessScopeStore`。只按事件更新，`revision` 跳号时重拉 `thread_access_scope_snapshot`；不持久化、不做判断。

```ts
// ThreadAccessScopeChangedPayload（真相源 thread_access_scope/mod.rs，specta 生成到 src/generated/commands.ts）
interface ThreadAccessScopeChangedPayload {
  revision: number;
  reason: "set" | "inherited" | "thread_deleted";
  conversation_id: string;
  scope: "restricted" | "full" | null; // null = 这个对话回到跟随全局
}
```

- **规则**：只存与全局不同的对话。设的值与此刻全局相同就删行（回到跟随全局）；行一旦写下就一直留着，之后全局怎么变都不动它，直到用户手动改回或对话删除。
- **分叉继承**（`thread_access_scope_inherit`，分叉与子执行线转正式对话都走它）：新对话照抄来源对话的覆盖，来源没有覆盖新对话也没有。抄不成（来源不在了、写库失败）**不落到全局**，而是给新对话写一行受限覆盖并记日志（此刻全局就是受限也写，之后全局放宽它也不跟着变）；连受限也写不进去，命令返回错误，前端删掉刚建的新对话、拦住这次分叉并提示重试（`src/stores/chatActions/threadForkAction.ts::inheritForkAccessScope`）。
- **判定**：宿主只有一个口 `FileSecurityGuard::access_scope_for_thread`（`security/fs_guard/thread_access.rs`），先看对话覆盖，没有才用全局；**覆盖读不出来按受限**。隔离工作树里的子代理按父对话；定时任务、远端控制的对话各用自己的对话 id；不带对话 id 的调用（界面侧的文件命令、预览白名单）与父对话为空的用户分支工作树按全局。
- **Agent 侧**：sidecar 每轮从 `/secure/config/scope?thread_id=…` 取生效值写进提示文字（有 10 秒缓存），切换后最多滞后 10 秒；真正的放行与拦截在宿主，切换立即生效。
- 手机端本版不能改，也不发手机帧。
- 名称常量：`ipc::constants::thread_events::THREAD_ACCESS_SCOPE_CHANGED`，需重跑 `codegen:ipc`。错误码见 `error-codes.md` §19.2.1。

### 2.62 插件包裹跨窗口拖拽：`plugin_chip_drag_window_signal`（0.4.6）

把插件窗口里拖起的包裹（`chat.chip_drag`，拖拽契约 §5）拖到主窗口输入框。坐标一律由宿主读系统光标得出，插件报的坐标不用。实现在 `src-tauri/src/plugin/window/chip_drag/`。

- **start / end 走 §2.57 窗口中继**：壳页把插件的 `chat.chip_drag` 交 `plugin_window_relay_invoke`。`relay_policy::admit_method` 里单独一个分支交给 `chip_drag::admit`：只放行 `start` / `end`；start 必须带壳页核实的 `user_activated`，否则 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`；不核能力，主窗口按宿主填的 `plugin_id` 查清单 `chat_chips[]`。时限 `CHIP_DRAG_RELAY_TIMEOUT` 3 秒，到时不重试。转主窗口之前，`chip_drag::flow::stamp_relay` 先开或结宿主拖拽会话（单会话，新的 start 取代旧的），删掉参数里的 `x` / `y`，写入宿主算出的 `host_point`（主窗口视口 CSS 坐标；光标不在主窗口上时为 `null`）。end 不看手势，改为核对会话，并读系统主键：仍按着就按伪造的结束处理（`PLUGIN_CHIP_DRAG_END_REJECTED`）。end 应答 `ok` 且 `result.inserted === true` 时，宿主把主窗口拉到前台（`relay.rs` 里与 `FOCUS_MAIN_ON_SUCCESS_METHODS` 并列的一行调用 `chip_drag::relay_hook::focus_main_after_drop`，判定在 `chip_drag::focuses_main`）；start 不拉，否则拖拽中途会盖住插件窗口。
- **move 不走中继**：壳页拖拽期间每帧至多一个在途的 `plugin_chip_drag_poll { instance_id, drag_id }`（间隔 `CHIP_DRAG_POLL_INTERVAL_MS` 16 ms）。宿主读 `GetCursorPos`，用 `WindowFromPoint` + `GetAncestor(GA_ROOT)` 判光标下最上层的根窗口，和主窗口、本窗口比；判断不了按「其他窗口」。坐标按该窗口的 `scale_factor` 和 `inner_position` 换算成视口坐标，多显示器混合 DPI、负坐标都按物理像素算。返回 `{ over_self, over_main, primary_down, escape_down }`：`over_self` 给壳页画预览。光标在主窗口内时，宿主按 `MOVE_MIN_INTERVAL` 8 ms 节流，向主窗口投 `move`；离开时补投一次 `point: null`。
- **取消与松手**：`plugin_chip_drag_signal { instance_id, drag_id, signal: "cancel" | "release", reason? }` 先结束会话。`cancel` 向主窗口投 `cancel`；壳页在 Esc、窗口真失焦、插件 `cancel`、中继失败、轮询失败、卸载时发。`release`：壳页轮询发现 `primary_down` 由 true 变 false 就发（插件 iframe 收不到 iframe 外的 pointerup）。宿主再读一次系统主键与光标，只按自己读到的处理（`chip_drag::judge_release`）：主键仍按着按伪造处理（投 `cancel`/`forged_end`，回 `PLUGIN_CHIP_DRAG_END_REJECTED`）；光标不在主窗口内投 `cancel`/`released_outside`；在主窗口内就由 `chip_drag::relay_hook::deliver_chip_drop` 以 §2.57 中继请求代发一条 `chat.chip_drag` end（`{ phase: "end", drag_id, host_point }`，`user_activated: false`、`granted` 为空），主窗口走同一个 `endPluginChipDrag`，用 start 时存下的包裹草稿插入；`inserted === true` 时同样把主窗口拉到前台。主窗口没应答时投 `cancel`/`relay_unavailable`。插件的 end 与壳页的 release 谁先结束会话算谁，只生效一次：后到的信号回 `{ delivered: false, inserted: false }`，后到的插件 end 由壳页回 `{ inserted: false, delivered: false }`，都不报错。信号应答是 `{ delivered, inserted }`：release 要等主窗口对代发 end 的应答，`inserted` 即主窗口是否插入；cancel、松手在主窗口外恒为 `false`。壳页对插件 start 的回包和主窗口内拖拽一样挂到拖拽结束，用 release 或插件 end 的 `inserted` 完成，取消一律 `false`，只完成一次；兜底 `CHIP_DRAG_OUTCOME_FALLBACK_MS`（总时长 20 秒加 4 秒余量）到点必回 `false`。宿主自己也会发 `cancel`：超时（`timeout`）、被取代（`superseded`）、伪造的结束（`forged_end`）、读不到光标（`pointer_unavailable`）。
- **事件 `plugin_chip_drag_window_signal`**（宿主 → 主窗口，只 `emit_to("main")`）。payload 是 `PluginChipDragWindowSignalPayload { kind: "move" | "cancel", drag_id, instance_id, plugin_id, point?, reason? }`，身份字段都由宿主按会话填。主窗口端 `src/features/plugin-window/relay/relayChipDragHandler.ts` 以 `window:<instance_id>:<drag_id>` 为会话键，转给 `pluginChipDragSession` 的 move / cancel；落下不走本事件，走上面的 end。
- **调用方限制**：两条命令在插件窗口壳页白名单 `PLUGIN_WINDOW_SHELL_COMMANDS` 里，实现里再按调用方 label 查插件窗口登记表、核对 `instance_id` 和会话；网页子 WebView 和浏览器标签调不了。
- **不做的事**：不设鼠标穿透（`set_ignore_cursor_events` 会丢掉系统鼠标捕获），也不把插件窗口调成半透明（不改变命中，还有 WebView2 透明渲染的风险）。插件窗口盖住主窗口时，光标下最上层是插件窗口，按「不在主窗口上」处理，提示用户把窗口挪开或改用按钮。
- **平台**：只在 Windows 实现；非 Windows 编译时两条命令和打戳都返回 `PLUGIN_CHIP_DRAG_UNSUPPORTED`。
- 名称常量真相源：`src-tauri/src/ipc/constants/plugin_window_events.rs::PLUGIN_CHIP_DRAG_WINDOW_SIGNAL`（codegen 枚举源 `CHIP_DRAG_ALL`，由 `codegen_ipc::host_events` 接在 `RELAY_ALL` 之后）↔ 生成的 `HOST_EVENT.PLUGIN_CHIP_DRAG_WINDOW_SIGNAL`。类型源头在 `chip_drag/types.rs`。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。前端契约 `src/platform/pluginChipDragCommands.ts` 与事件 `pluginChipDragEvents.ts` 都引用 `src/generated` 的生成类型和常量，事件由 `pluginWindowRelayEvents.ts` 展开并入 `EVENT.HOST`。错误码见 `error-codes.md` §59。

### 2.63 归档：`workspace_archive_changed` / `thread_archive_changed`（0.4.7）

项目与对话的归档状态变化。两个事件都经 `crate::host::emit(...)` 广播到所有窗口（支 9a 起发送点下沉到不挂 gui 的 core，图形版与终端桥共用；payload 不变，没有新增事件）（含发起窗口），多窗口据此同步；状态没变（已是目标状态、批量里没有实际改动）不发。

- **`workspace_archive_changed`**：来源 `src-tauri/src/commands/workspace_core/manage.rs::set_archived`（图形版 `workspace/archive.rs::workspace_set_archived` 与终端桥 `workspaces.archive` 共用，经 `workspace_core::broadcast` → `crate::host::emit`），项目的 `archived_at` 实际变化时发。只表示项目本身，名下对话的 `thread.archived_at` 不变。
- **`thread_archive_changed`**：来源 `src-tauri/src/commands/storage/thread_archive_core.rs`（`crate::host::emit`；图形版 `storage/thread_archive.rs` 与终端桥 `threads.archive` / `threads.purge` 共用）。`thread_set_archived` 有实际改动时发一次（`kind` 为 `archived` / `restored`，`thread_ids` 只含实际改了的）；`thread_purge` 成功时发（`kind` 为 `purged`，`archived_at` 为 null），同时照常通知终端版这条对话已删除。
- **典型监听方**：`src/features/archive-sync/useArchiveEventsSync.ts`（挂在 `useWindowWorkspaceClaims` 里，只此一份）：收到项目事件重拉 `workspaceStore`；收到对话事件就地更新 `chatStore.threads[].archivedAt`，`purged` 时从对话列表与已开标签里移除。

```ts
// 真相源 src-tauri/src/commands/archive.rs，specta 生成到 src/generated/commands.ts
interface WorkspaceArchiveChangedPayload {
  uuid: string;
  archived_at: string | null; // RFC3339；null = 已恢复
}
interface ThreadArchiveChangedPayload {
  thread_ids: string[];
  kind: "archived" | "restored" | "purged";
  archived_at: number | null; // 毫秒；只有 archived 时有值
}
```

- 名称常量真相源：`src-tauri/src/ipc/constants/thread_events.rs::{WORKSPACE_ARCHIVE_CHANGED, THREAD_ARCHIVE_CHANGED}`（由 `codegen_ipc::host_events` 并入 `HOST_EVENT`）↔ 前端 `EVENT.HOST.*`（登记在 `src/platform/threadEvents.ts`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。错误码见 `error-codes.md` §62，数据语义见 `data-lifecycle.md`「归档（0.4.7）」。

### 2.64 项目重定位：`workspace_relocated`（0.4.7）

项目改到了新目录。来源 `src-tauri/src/commands/workspace_core/relocate.rs::confirm`（图形版 `workspace/reconcile.rs::workspace_reconcile_confirm` 与终端桥 `workspaces.relocate` 共用）：action=move 确认成功（库事务已提交、提交后的文件型改写已跑过一遍、Agent 终端已作废、`sync_runtime` 已推完）后经 `workspace_core::broadcast` → `crate::host::emit(...)` 广播到所有窗口（含发起窗口）。重定位入口（`workspace_relocate_preview`）和新建项目入口（`workspace_reconcile_preview` 认出已有项目）的 move 都发；`idempotent_refresh`、`register`、`rebind` 不发，失败不发。文件型改写有 warning 时照发（warning 在命令结果 `relocated.warnings` 里，宿主留着 pending 键续做）。同一次 confirm 里 `restoreArchived` 实际清了归档时，紧跟着再发一次 §2.63 的 `workspace_archive_changed`（`archived_at: null`）。

- **典型监听方**：`src/features/archive-sync/useArchiveEventsSync.ts`（与 §2.63 同一份）：`forgetWorkspaceCaches(uuid)`、`bumpFileTree()`、重拉 `workspaceStore`。

```ts
// 真相源 src-tauri/src/commands/workspace/reconcile.rs，specta 生成到 src/generated/commands.ts
interface WorkspaceRelocatedPayload {
  uuid: string;
  old_path: string; // 库里原来的路径
  new_path: string; // 规范化后的新路径
}
```

- 字段命名与 `WorkspaceArchiveChangedPayload` 一致，是 snake_case。
- 名称常量真相源：`src-tauri/src/ipc/constants/thread_events.rs::WORKSPACE_RELOCATED`（紧挨 `WORKSPACE_ARCHIVE_CHANGED`，由 `codegen_ipc::host_events` 并入 `HOST_EVENT`）↔ 前端 `EVENT.HOST.WORKSPACE_RELOCATED`（登记在 `src/platform/threadEvents.ts`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。错误码见 `error-codes.md` §64，数据语义见 `data-lifecycle.md`「项目重定位（0.4.7）」。

### 2.65 `issue_ext_decision_changed`（0.4.7 P6 外部审批决定）

一条外部审批的决定行（`issue_ext_decision`）结算了：生效、已被别人处理或失败。

- **来源**：宿主 `src-tauri/src/issues/platform/ext_decide_events.rs::changed`，由 `ext_decide_host.rs::announce` 调；入口是 Tauri 命令
  `issue_ext_decide`（确认卡 `via=agent_card`、待办详情 `via=detail_button`）与无确认执行路由 `/secure/issue/ext/decide`（`mode=execute`）。
- **发送方式**：`app.emit("issue_ext_decision_changed", payload)` 全窗口广播（借 `agent_browser::app_handle`，句柄未注册时静默跳过）。
- **触发时机**：结果已提交之后。重放（之前已定、这次没发命令）不发；认领没拿到（`ISSUE_EXT_DECISION_IN_PROGRESS` /
  `ISSUE_EXT_DECISION_CONFLICT`，决定行没变）不发；还没认领就被拒（参数、能力、`ISSUE_EXT_NOT_DECIDABLE` 等，没有决定行）不发。
  生效 / 已被别人处理时另发 `issue_intake_changed`（带 `intake_id`）、`issue_changed`（接受过的任务）与 `issue_sync_changed`（来源）；失败只发本事件。
- **典型监听方**（P8 接）：待办详情与收件箱重读；确认卡在命令回包里就拿到结果，不靠本事件。
- **边界**：只带 id 与状态，不带标题、理由、外部正文。

```ts
// IssueExtDecisionChangedPayload（真相源 issues/platform/ext_decide_events.rs，specta 生成到 src/generated/commands.ts，字段蛇形）
interface IssueExtDecisionChangedPayload {
  decision_id: string; // "extd_…"
  platform: string; // 来源 id
  external_id: string;
  intake_id: string | null;
  issue_id: string | null;
  state: "succeeded" | "already_handled" | "failed";
}
```

- 状态取值是 `ext_decide_constants::STATE_*`；`running` 不发。
- 名称常量真相源：`src-tauri/src/ipc/constants/issue_ext_events.rs::ISSUE_EXT_DECISION_CHANGED`（经 `ipc/constants.rs::events`
  重新导出、进 `ALL`）↔ 生成的 `HOST_EVENT.ISSUE_EXT_DECISION_CHANGED`。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。错误码见
  `error-codes.md` §65。
- 前端装配：`EVENT.HOST.ISSUE_EXT_DECISION_CHANGED`（`src/platform/issueEvents.ts`，和其他 `ISSUE_*` 宿主事件放在一起）。
  典型监听方是外部审批详情 `src/features/issues/ext/useExtItem.ts`：按 `intake_id` / `issue_id` 过滤出本条目，然后重读 `issue_ext_item_get`。
### 2.66 `ui_theme_changed`（0.4.6 用户主题）

当前账号的生效主题变了。来源 `src-tauri/src/commands/ui_theme/mod.rs::notify_changed`，`app.emit(...)` 广播到所有窗口（含发起窗口），插件独立窗口经 `plugin/window/listen_bridge.rs` 的 `PLUGIN_WINDOW_LISTEN_EVENTS` 白名单转发。

- **触发时机**：`ui_theme_apply` / `ui_theme_revert` / `ui_theme_reset` 成功；`ui_theme_delete` 删的是当前主题（先回官方主题）；`ui_theme_import` 带 `replaceThemeId` 覆盖的正是当前主题。发完后在阻塞线程池里刷新「跟随当前主题」的登录页副本，刷新失败只记日志。
- **典型监听方**（P4）：各窗口的主题层收到后重新 `ui_theme_load`，用 `revision` 丢掉过期的结果。

```ts
// 真相源 src-tauri/src/theme/report.rs，specta 生成到 src/generated/commands.ts
interface ThemeChangedPayload {
  themeId: string | null; // null = 官方主题
  revision: number; // active.json 的修订号
}
```

- payload 不含主题内容、路径或账号标识。
- 名称常量真相源：`src-tauri/src/ipc/constants/theme_events.rs::UI_THEME_CHANGED`（由 `codegen_ipc::host_events` 并入 `HOST_EVENT`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。错误码见 `error-codes.md` §68，数据语义见 `data-lifecycle.md` 的 `user.ui_theme` / `machine.login_theme`。

### 2.67 `ui_theme_import_progress`（0.4.6 用户主题）

`.sdt` 导入进度。来源 `src-tauri/src/commands/ui_theme/import.rs::ui_theme_import`，`emit_to(发起导入的窗口 label, ...)` 只发给发起的那个窗口；导入核心按 100 ms 节流。

```ts
// 真相源 src-tauri/src/theme/report.rs
interface ThemeImportProgress {
  requestId: string; // 前端发起导入时给的 id（≤64 个 [A-Za-z0-9_-]），前端据此过滤
  stage: ThemeImportStage; // 见 report.rs
  doneBytes: number;
  totalBytes: number;
  currentEntry: string | null; // 包内条目名
}
```

- 取消用 `ui_theme_import_cancel(requestId)`；取消后 `ui_theme_import` 以 `UI_THEME_CANCELLED` 结束，暂存目录由导入自己删。
- 名称常量真相源：`src-tauri/src/ipc/constants/theme_events.rs::UI_THEME_IMPORT_PROGRESS`。不进插件窗口转发白名单。

### 2.68 `team_changed`（支3 办公室与团队）

办公室、团队、角色或角色资料在**终端**里改了。

- **来源**：终端桥 `team.*` 的写方法成功后，`src-tauri/src/tui_bridge/team/mod.rs::notify_changed` 同时做两件事：终端侧经桥广播同名事件（§7A.4），图形版侧由 `team_core/notify.rs::emit_to_gui` 经 `HostContext::emit` 发本事件。图形版自己的 `team_*` 写命令**不发**：前端写完已就地更新列表，再收一份会和乐观更新撞车。
- **发送方式**：全窗口广播，best-effort；宿主上下文没注册（单测、早期启动）或发送失败只记 debug。
- **payload**（宿主用 `serde_json::json!` 拼，不经 specta；前端类型在 `src/platform/teamEvents.ts::TeamChangedPayload`）：

```json
{ "kind": "office", "id": "<办公室的 thread id>" }
```

- `kind`：`office` / `team` / `role` / `role_memory` / `role_experience` / `role_knowledge`（`team_core/notify.rs::kinds`）。
- `id`：改动对象的 id（办公室为 thread id，资料为角色 id）；缺省表示这一类整体重读。
- **典型监听方**：`src/features/agent-team/useTeamChangedSync.ts`（挂在 `useWindowThreadOwners` 的跨窗口同步里，不随团队页卸载）。`office` / `team` 静默重读办公室列表（`officeStore::refreshOffices`），`team` / `role` 静默重读角色库与团队（`teamLibraryPersistence::refreshTeamLibrary`）；只重读已经读过（`READY`）的列表，不动 `status`、不闪加载态。`role_memory` / `role_experience` / `role_knowledge` 由角色编辑器各标签页打开时现读，不单独处理。
- 冷启动不补读：团队页首次打开时本来就从宿主读。
- 名称常量真相源：`src-tauri/src/ipc/constants.rs::events::TEAM_CHANGED`（进 `ALL`）↔ 生成的 `HOST_EVENT.TEAM_CHANGED`，前端 `EVENT.HOST.TEAM_CHANGED`（登记在 `src/platform/teamEvents.ts`）；终端桥事件名 `tui_bridge/protocol_team.rs::events::TEAM_CHANGED` 与客户端 `tui/src/protocol/team.rs` 同值。改动后需重跑 `codegen:ipc`。错误码见 `error-codes.md` §88。
### 2.69 `settings_changed`（Agent 偏好写后通知）

Agent 偏好的某一组改好了。来源 `src-tauri/src/settings_core/notify.rs::changed`：各组的写入函数（图形版命令和终端桥方法 `settings.<组>.set` 走同一个函数）成功落盘后调它，它向两端各推一份：

- 图形版：`HostContext::emit` 广播到所有窗口（含发起窗口）；
- 终端：`tui_bridge` 广播同名事件（`docs/桥协议.md` 的 `settings_changed`），打开着的 `/settings <组>` 面板重读。

```ts
// src/platform/settingsEvents.ts
interface SettingsChangedPayload {
  section: string; // models / safety / web_research / runtime / subagent_ws / prompt_supplement / storage / default_shell / autostart / browser
  fields: string[]; // 改到的字段名，不是值
  initiator: "desktop" | "terminal"; // 谁发起的
}
```

- **payload 不带值**：收到后自己重读。值的形状和权限只在读接口里写一份；日志和事件里不会出现提示词正文之类的内容。
- **发不出去只记 warn**（`settings_core` 日志目标），不影响已经落盘的写入。
- **典型监听方**：统一用 `src/features/settings/useSettingsChanged.ts`（组件用 `useSettingsChanged(sections, onChange)`，store 用 `subscribeSettingsChanged`）。
  - `configStore`：`safety` / `prompt_supplement` / `storage` → `loadConfig`；
  - `promptCacheTtlStore`：`runtime` / `safety` / `models` / `subagent_ws` → 重新 `load`；
  - `modelStore`：`models` → 重读模型分配；
  - 设置页 Agent 各页（运行方式、安全、联网检索、子 Agent 沙箱、影子排除）：对应组 → 重读本页；
  - 记忆、规则、沙箱页（8b）直接调 `useSettingsChanged`。
  - `autostart` → 「系统」页的开机启动行 `AutostartRow` 重读（只认 `initiator: "terminal"`：自己切换时写入应答里的
    `otherDisabled` 提示重读后就没了）；`browser` → `AgentBrowserSection`、`AgentBrowserAccountsList` 重读。
  - `default_shell` 图形版不订：「默认终端」只订 §2.71 `ui_pref_changed`（带值），免得刷新两次。
- **`default_shell` / `autostart` / `browser` 三组**（支10b、支6）：写入函数的签名里不带 `HostContext`，经
  `notify::changed_in_host` 取进程级上下文再发。来源与字段名：
  - `default_shell`：`terminal::default_shell_core::apply`（终端）与 `on_preference_set`（图形版 `ui_pref_set` 写了
    `terminal.shell.*` 键），字段 `kind` / `command_lines`；
  - `autostart`：`autostart::set`，字段 `enabled`，打开时顺带关掉了另一项再加 `other_enabled`；
  - `browser`：`agent_browser_settings_core::set_login_mode`（`login_mode`）、`clear_login_choices`（`remembered_sites`）、
    `browser_credential_core::upsert` / `delete`（`vault`，删了才发；账号密码卡经 `upsert_for_agent`：手机卡片经图形版宿主写，记 `desktop`，终端卡片记 `terminal`）。
  - 图形版自己保存用户配置也会收到一条（`initiator: "desktop"`），多重读一次，无害。
- **已知缺口**：图形版改「通用设置」（运行方式等）目前从前端直接 PUT sidecar，不经 `settings_core`，所以**不发**这条事件，终端看不到图形版的这类改动，直到终端重开面板；并发写由终端写入时的 `base` 比对（STALE）兜底。
- 名称常量真相源：`src-tauri/src/ipc/constants/settings_events.rs::SETTINGS_CHANGED`（经 `events` 重导出，codegen 由 `codegen_ipc::host_events` 并入）↔ 生成的 `HOST_EVENT.SETTINGS_CHANGED`，前端 `EVENT.HOST.SETTINGS_CHANGED`（登记在 `src/platform/settingsEvents.ts`，经 `hostEventGroups.ts` 并入）；桥侧同名常量 `tui_bridge::protocol_settings_write::events::SETTINGS_CHANGED`，`notify_tests.rs` 断言两者相等。改动后需重跑 `codegen:ipc`（`src/generated/ipc_constants.ts` 不手改）。不进插件窗口转发白名单。

### 2.70 `folders_changed`（0.4.7 侧栏分组进 user.db，Q-257 4a）

某个项目的侧栏分组（子抽屉）或对话归组变了。来源 `src-tauri/src/folders_core/notify.rs::notify_changed`，经 `HostContext::emit` 广播到所有窗口（含发起窗口）；图形版命令、终端桥、手机随行三个入口调的是同一套 `folders_core`，所以哪一端改的都发这一条。

- **触发时机**：`create` / `update` / `delete` / `reorder` / `move_thread` / `import` 有实际改动、事务已提交之后。已是目标状态（同名、同置顶、已在这个分组里）不发；全局对话（`workspace_id` 为空）没有分组，不发。删项目时随删除事务清掉了分组，提交后补发一条（`storage/workspace_delete_plan.rs`）；删对话时随删除事务清掉的归属不另发（对话本身的删除事件已经让监听方刷新，宿主快照也不会再带上这条归属）。
- **典型监听方**：
  - 图形版 `src/features/chat/sidebarFolders/sidebarFolderStore.ts`：经 `listenFoldersChanged`（`src/platform/listen.ts`）订阅一次，已拉过全量时按 `workspace_id` 调 `folders_list` 重读这个项目；全量拉取还没回来时记下，拉完再整份重读。手机随行桥随 store 变化推 `projects.changed`。
  - 纯终端宿主的手机投影：`mobile/business/headless/folders.rs` 经宿主订阅 `crate::host::subscribe` 挂同一事件，下一拍推 `projects.changed`。
  - 终端桥：`tui_bridge/folder_sync.rs` 转成同名桥推送（§7A「侧栏分组」）。

```ts
// 真相源 src-tauri/src/folders_core/types.rs，specta 生成到 src/generated/commands.ts
interface FoldersChangedPayload {
  workspace_id: string; // 项目 uuid，不会是空串
}
```

- 字段 snake_case，与命令输出的 `FolderSnapshot` 一致。payload 只带项目 id，不带分组名、对话标题。
- 名称常量真相源：`src-tauri/src/folders_core/constants.rs::FOLDERS_CHANGED`，同文件的 `HOST_EVENTS` 由 `codegen_ipc::host_events` 并入宿主事件全集，生成 `HOST_EVENT.FOLDERS_CHANGED` ↔ 前端 `FOLDERS_HOST_EVENT.FOLDERS_CHANGED`（登记在 `src/platform/foldersEvents.ts`，不加进 `ipc/constants` 或 `platform/events.ts`，避免动到 loc 基线里的大文件）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。不进插件窗口转发白名单。错误码见 `error-codes.md` §94，数据语义见 `data-lifecycle.md`「侧栏分组（0.4.7）」。

### 2.71 `ui_pref_changed`（方案 C 支10b 宿主侧改了 UI 偏好）

宿主侧（不是图形版前端自己）写了某个 UI 偏好。都经 `src-tauri/src/commands/ui_preferences.rs::publish_ui_pref_changed`
（`crate::host::emit`）广播，两种宿主都发；纯终端宿主没有窗口，只有宿主内订阅方收得到。两个来源：

- `src-tauri/src/terminal/default_shell_core.rs::apply`：终端 `settings.default_shell.set` 每写成一个 `terminal.shell.*` 键发一条；
- `src-tauri/src/tui_bridge/ui_prefs_set.rs`：终端 `settings.ui_pref.set` 写成后发一条（Q-276）。

图形版前端自己的 `ui_pref_set` 不发这条（前端已就地更新）。

**和桥推送 `ui_prefs_changed` 的区别**：`ui_prefs_changed`（`docs/桥协议.md`）只发给终端客户端，终端据此刷新自己的界面；
本事件发给图形版窗口与宿主内订阅方，图形版的 ui_prefs 镜像据此更新。终端改一项偏好时两条各发一次。
与 §2.69 `settings_changed` 也不重复：那条不带值、只说「这一组变了」，给终端 `/settings` 和设置页重读；本事件带键和值，
只给 ui_prefs 镜像。

```ts
// 真相源 src-tauri/src/commands/ui_preferences.rs::ui_pref_changed_payload；TS 类型手写在 src/platform/uiPrefEvents.ts
interface UiPrefChangedPayload {
  key: string; // 偏好键，如 "terminal.shell.defaultKind"、"chat.expandProcessFolds"
  value: string; // 写进 ui_prefs.db 的值（已规范化：类型是 power_shell / cmd，命令行已去首尾空白，开关是 "1" / "0"）
}
```

- **典型监听方**：`src/app/shell/useUiPrefExternalSync.ts`（AppShell 挂一次）→ `uiPreferencesStore.applyExternal`：只改内存、
  不再写回；同一键还没落盘的本地修改作废。「设置 › 系统与插件 › 默认终端」随之刷新（只订这一条，不订 §2.69）。
- 名称常量真相源：`src-tauri/src/ipc/constants/ui_pref_events.rs::UI_PREF_CHANGED`。不进插件窗口转发白名单。

### 2.72 `screenshot_event`（0.4.6 输入框截图）

截图会话的状态通知，一个事件名按 `kind` 区分。来源 `src-tauri/src/screenshot/win/notify.rs`（非 Windows 不发）。前端一律经 `src/platform/screenshot.ts::listenScreenshotEvent` 订阅（内部用 `listenHostEventInWindow`，只收发给本窗口或广播的那几条），业务代码不直接 `listen`。

| kind | 发给谁 | 触发时机 |
| --- | --- | --- |
| `captured` | 只发目标窗口（`emit_to(webview_window(target_label))`）：按钮发起时是发起的窗口，快捷键发起时是主窗口 | 框选窗口提交的 PNG 校验通过、已暂存。目标窗口收到后用 `screenshot_result_take(sessionId)` 取字节；别的窗口收不到，多窗口时不会抢结果。 |
| `ended` | 所有应用窗口 | 会话结束：`committed`（已暂存结果，紧跟在 `captured` 之后）、`cancelled`（Esc、取消按钮、框选窗口被关、会话期间显示器布局变化）、`failed`（取帧失败、建窗失败、首帧超时，`code` 为 `SCREENSHOT_CAPTURE_FAILED` / `SCREENSHOT_OVERLAY_FAILED`）。 |
| `hotkey_state` | 所有应用窗口 | 全局快捷键注册结果变化：登录后自动注册、改快捷键、录制改键暂停与恢复、退出登录注销。 |

```ts
// 真相源 src-tauri/src/screenshot/types.rs::ScreenshotEvent，specta 生成到 src/generated/commands.ts
type ScreenshotEvent =
  | {
      kind: "captured";
      session_id: string;
      target_label: string; // 结果的目标窗口；前端再核一遍是不是自己
      width: number; // PNG 像素尺寸
      height: number;
      byte_len: number;
      auto_send: boolean; // 发起时的「截完自动发送」设置
    }
  | { kind: "ended"; session_id: string; outcome: "committed" | "cancelled" | "failed"; code: string | null }
  | { kind: "hotkey_state"; hotkey: string; state: ScreenshotHotkeyState }
  | { kind: "overlay_active"; session_id: string; monitor_index: number };
// ScreenshotHotkeyState: registered | conflict | invalid | failed | disabled | suspended | unsupported
```

- `overlay_active`（某块屏开始拉框，别的屏清掉选区）**不走这个事件名**：框选窗口挂载时把一个 `Channel` 的 id 交给 `screenshot_overlay_bootstrap`，宿主只经本会话各框选窗口的通道发，别的窗口和插件窗口都收不到，也不用为它加 capability。类型与上面同一个联合，平台层 `screenshot.ts` 按通道接收。
- 结果字节不进事件 payload：`screenshot_result_take` 只认目标窗口的 label，label 对不上报 `SCREENSHOT_SESSION_NOT_FOUND` 且不消费结果；取一次即删，60 秒没人取丢弃（`SCREENSHOT_RESULT_GONE`）。
- payload 不含图像内容、路径或账号标识。不进插件窗口转发白名单。
- 名称常量真相源：`src-tauri/src/ipc/constants/screenshot_events.rs::SCREENSHOT_EVENT`（由 `codegen_ipc::host_events` 并入 `HOST_EVENT`；前端 `src/platform/screenshotEvents.ts` 展开进 `EVENT.HOST`）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。错误码见 `error-codes.md` §96，设置项见 `data-lifecycle.md` 的 `ui_prefs.db`。

### 2.73 `channel_peer_pending`（0.4.6 系统通知 R5）

- **来源**：`src-tauri/src/channel/notify_events.rs::peer_pending`，调用点 `channel/peer_admission.rs::reject`：名单外的会话来消息、
  `record_pending_peer` 返回「第一次记进待批准列表」时发；同一会话再敲不发。
- **发送方式**：`crate::host::emit` 全窗口广播；同时发宿主提醒 `AttentionKind::ChannelPeerPending`（纯终端宿主据此弹系统通知）。
- **典型监听方**：图形版前端系统通知（待处理类，tag `channel-peer:<provider>:<peer_id>`）。best-effort，冷启动不补发；
  待批准列表本身在设置页里。

```ts
// 真相源 src-tauri/src/channel/notify_events.rs，specta 生成到 src/generated/commands.ts（字段蛇形）
type ChannelPeerPendingPayload = {
  provider: string; // 渠道 slug，如 "lark"
  peer_id: string; // 路由 id，批准时用，不显示
  peer_display: string; // sender.name，拿不到为 ""（不放平台内部 id）
};
```

- 名称常量真相源：`channel/notify_events.rs::CHANNEL_PEER_PENDING`（`HOST_EVENTS` 经 `codegen_ipc::host_events` 并入 `HOST_EVENT`）。
  不进插件窗口转发白名单。

### 2.74 `channel_inbound`（0.4.6 系统通知 R5）

- **来源**：`src-tauri/src/channel/notify_events.rs::inbound`，调用点 `channel/runner/inbound.rs::handle_inbound`：已过入站裁决、去重、
  专注转发拦截和 `!` 命令，对话已落库（`ensure_thread` 成功）之后、起轮之前。`!` 命令、重投、未获准的消息不发。
- **发送方式**：同 §2.73；宿主提醒是 `AttentionKind::ChannelInbound`。
- **典型监听方**：图形版前端系统通知（纯信息类，按渠道会话合并，tag `channel:<thread_id>`）。

```ts
type ChannelInboundPayload = {
  thread_id: string;
  provider: string;
  sender_display: string; // 同 peer_display
  content_kind: "text" | "image" | "file" | "other"; // 类型上是 string
  snippet: string | null; // 只有 text 时有：先过日志脱敏（security::redaction）再裁到 80 字
};
```

- 名称常量真相源：`channel/notify_events.rs::CHANNEL_INBOUND`（同 §2.73）。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.75 `notify_policy_changed`（0.4.6 系统通知 R9）

- **来源**：`src-tauri/src/notify/policy_cap.rs`。企业管理员在 UB 设的通知内容上限 `notify_preview_max`（同步域 `policy`，快照域，
  上限在条目顶层）由 `sync/policy_pull.rs` 拉来写入；换账号（`sync::activation` 换作用域）与 `sync_deactivate` 清空。
  **只在上限的值变了时发**；个人账号不拉 `policy`，永远是 `null`。
- **发送方式**：`crate::host::emit` 全窗口广播。
- **典型监听方**：图形版前端 `features/os-notify/notifyPolicyStore.ts`：启动时用命令 `notify_policy_get` 读一次，再订本事件。
- **口径**：严格度 `full` < `source` < `none`，生效档 = 用户设置 `notify.preview` 与上限里更严的一档；上限 `full` 等于
  没有上限。宿主的统一闸门（纯终端宿主与图形版 `desktop_notify` 命令）在 `notify::prefs::current` 里套同一口径。
  线上解析：缺字段或 `null` → 没有上限；认不得的值 → `none`。

```ts
// 真相源 src-tauri/src/notify/policy_cap.rs，specta 生成到 src/generated/commands.ts（字段蛇形）
type NotifyPreview = "full" | "source" | "none";
type NotifyPolicy = {
  preview_max: NotifyPreview | null; // null = 没有上限
};
```

- 名称常量真相源：`notify/policy_cap.rs::NOTIFY_POLICY_CHANGED`（`HOST_EVENTS` 经 `codegen_ipc::host_events` 并入 `HOST_EVENT`）。
  不进插件窗口转发白名单。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.76 `content_audit_notice_changed`（0.4.6 Q-314 内容合规检测告知）

- **来源**：`src-tauri/src/sync/content_audit/notice.rs`。企业在 UB 开关内容合规检测（同步域 `policy` 快照条目的
  `content_audit`，UB 契约 `content-audit.md` §4）由 `sync/policy_pull.rs` 拉来写入；员工点「知道了」（命令
  `content_audit_notice_ack` 或终端桥 `auth.content_audit.ack`）后也发；换账号（`sync::activation`）与 `sync_deactivate` 清空。
  **只在告知的值变了时发**；个人账号不拉 `policy`，永远是 `null`。
- **发送方式**：`crate::host::emit` 全窗口广播。
- **典型监听方**：图形版前端内容合规告知（启动时用命令 `content_audit_notice_get` 读一次，再订本事件）。终端不订它，
  同一份在 `auth.status.content_audit`，变了由 `auth_watch` 推 `auth_changed`。
- **口径**：`notice_pending = 本账号已确认的 enabled_since ≠ 当前 enabled_since`：本机首次进企业、企业关了再开都会重新提示；
  一端确认，另一端随之收起。线上解析：缺字段、`null`、`enabled` 不是 `true` → 没开启（负载 `null`）；`notice_mode`
  缺字段 → `once`，认不得的值 → `persistent`。

```ts
// 真相源 src-tauri/src/sync/content_audit/notice.rs，specta 生成到 src/generated/commands.ts（字段蛇形）
type NoticeMode = "once" | "persistent";
type ContentAuditNotice = {
  enabled: boolean;        // 恒为 true（没开启时整个负载为 null）
  notice_mode: NoticeMode;
  notice_text: string;     // 企业自定义告知；空串时用各端默认文案，只显示不翻译
  notice_pending: boolean; // 本账号还没确认过这一次开启
} | null;
```

- 名称常量真相源：`sync/content_audit/notice.rs::CONTENT_AUDIT_NOTICE_CHANGED`（`HOST_EVENTS` 经 `codegen_ipc::host_events`
  并入 `HOST_EVENT`）。不进插件窗口转发白名单。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

### 2.77 `me_core_status_changed`（StablEdge Me 本地模型核心，D3b）

Me 形态里本地模型核心是跑在 sidecar 里的 MH 组件（对齐稿 v0.1 §9；宿主侧 `src-tauri/src/me_core/`）。状态来自 sidecar 握手带的组件初始化结果、界面「重试」和 sidecar 的重启 / 停下；一变，宿主全窗口广播一次，与上一次相同不发。团队版没有本地核心，从不发这条事件。

- **payload**：`CoreStatus`，按 `state` 区分：`not_started`、`starting`、`ready { version, generation }`（`generation` 是组件初始化代数）、`restarting { attempt }`（sidecar 重启中）、`failed { code, message }`，以及只在团队版由命令返回的 `unavailable`。不含任何令牌。
- **配套命令**：`me_core_status` 读当前状态（窗口刚打开时先读一次，再订阅本事件）。停在 `failed` 时，界面「重试」调 `me_core_restart`：宿主经管道发 `me.core.reinit` 让组件重新初始化（不重启 sidecar），状态依次经过 `starting` → `ready` 或再次 `failed`。管道没接上时不做任何事，等 sidecar 自己的重启带来新状态。
- **调用方限制**：`me_core_restart` / `me_core_key_set` / `me_core_key_delete` / `me_core_config_request` / `me_key_origins_list` / `me_key_origins_trust` / `me_key_origins_untrust` 在 `SURFACE_ONLY_COMMANDS` 里，只许应用界面调；`me_core_status` 不限。
- 名称常量真相源：`src-tauri/src/me_core/types.rs::EVENT_STATUS_CHANGED`（codegen 枚举源 `HOST_EVENTS`，由 `codegen_ipc::host_events` 接在最后）↔ 生成的 `HOST_EVENT.ME_CORE_STATUS_CHANGED`。前端契约 `src/platform/meCoreCommands.ts`，事件 `meCoreEvents.ts` 展开并入 `EVENT.HOST`。改动后需重跑 `codegen:ipc` 与 `codegen:commands`。

## 3. 前端内部事件

这类事件由前端自己 `emit`、自己 `listen`，用于多窗口/多模块同步状态；**宿主不消费，sidecar 不感知**。

### 3.1 `auth_token_updated`

- **来源**：前端 `src/api/auth/AuthManager.ts`
- **触发时机**：调用 `AuthManager.setToken(token)` 后
- **用途**：向其他窗口/模块广播登录 token 已更新
- **当前监听方**：`AuthManager` 自己的事件订阅逻辑，用于同步内存态 token

**payload**：

```ts
interface AuthTokenUpdatedEvent {
  token: string;
}
```

### 3.2 `auth_logout`

- **来源**：前端 `src/api/auth/AuthManager.ts`
- **触发时机**：调用 `AuthManager.clearToken()` 后
- **用途**：广播“当前登录态已失效/已清空”
- **当前监听方**：
  - `src/api/auth/AuthManager.ts`
  - `src/app/shell/AppShell.tsx`

**payload**（`src/platform/uiEvents.ts::AuthLogoutEvent`）：

```ts
interface AuthLogoutEvent {
  /** 可选。会话被服务端判死且原因明确时给出，目前只有 "password_changed"（内测问题 0077）。 */
  reason?: string;
}
```

普通登出与 4219 / 4220 会话失效仍是空对象。他处改密时 `clearToken("password_changed")` 带上 `reason`，其它窗口的 `AuthManagerRuntime` 用 `parseSessionEndReason` 解析（未登记的值按无原因处理），回调 `onAuthChange(false, reason)`，提示同样是「密码已修改，请重新登录」。

### 3.3 `skills_changed`

- **来源**：前端 `src/components/Skills/SkillStore.tsx`、`src/stores/chatStore.ts`
- **触发时机**：
  - 安装/启停技能后，前端主动广播；
  - 一次 agent 对话流结束后，前端调用 `skill_sync_from_sidecar` 成功时广播。
- **用途**：通知技能面板/聊天页重新拉取技能状态
- **当前监听方**：`src/components/Chat/ChatView.tsx`

**payload**：

```ts
interface SkillsChangedEvent {}
```

### 3.4 `open_settings`

- **来源**：前端系统提醒、帮助入口等需要跨 feature 请求主窗口导航的模块
- **用途**：请求主窗口打开设置页指定 tab；不携带业务数据
- **当前监听方**：`src/components/Layout/AppLayout.tsx`

**payload**：

```ts
interface OpenSettingsEvent {
  tab: "about";
}
```

### 3.5 `share_import_requested`

- **来源**：悬浮 IM 窗（label `colleague-im`）`src/features/collab/colleague-share/im-window/useShareActions.ts` 的「引入当前对话」
- **触发时机**：用户在 IM 窗某条转发上点「引入当前对话」；随后 IM 窗对收件人视角调用 `colleague_share_mark(op=imported)`
- **用途**：请求主窗口把这条转发引入当前对话（chip / 上下文注入由 F1b-4 消费队列实现）
- **当前监听方**：`src/features/collab/colleague-share/im-window/shareImportStore.ts`（`useShareImportListener`，只在主窗口挂载，经 `AppLayout` 的 `ColleagueImMainWindowBridge`），入队 `useShareImportStore.pending`，忽略 `source_window` 等于本窗口的事件
- **常量**：前端 `src/platform/shareEvents.ts` 的 `SHARE_UI_EVENT.SHARE_IMPORT_REQUESTED`，经展开并入 `EVENT.UI`。**Rust `ui_events` 登记由 H1 负责**（新增 `SHARE_IMPORT_REQUESTED = "share_import_requested"` 后跑 `codegen:ipc`，再把 shareEvents.ts 改为引用 `UI_EVENT`）

**payload**：

```ts
interface ShareImportRequestedEvent {
  share_uuid: string;
  /** 发起窗口的 label；接收方据此忽略自己发出的事件。 */
  source_window: string;
}
```

## 4. sidecar → 前端

当前登记为空，且**原则上禁止** sidecar 直接向前端发事件。

允许的治理路径只有一种：

1. sidecar 通过 HTTP / SSE / Security Gateway 把状态回给宿主；
2. 宿主汇聚、裁剪、审计后，再决定是否 `emit` 给前端。

`agent_stream` 是当前唯一明确范例：它不是 sidecar 直连前端，而是“sidecar SSE → 宿主转发 → 前端监听”。

### 4.1 工具结果契约：`[shell_end …]` 行（不是事件，登记在此便于检索）

- **来源**：宿主 Security Gateway 的 shell / terminal HTTP 回包带 `outcome` 字段（`src-tauri/src/terminal/outcome.rs::ShellOutcome`：
  `reason` / `code` / `code_source` / 可选 `wait_secs` / `pattern`）；sidecar `python/app/tools/shell_outcome.py` 把它渲染成
  工具结果**最后一行** `[shell_end reason=<r> code=<n|none> code_source=<s> …]`，原有 `[exit_code: N]` 行保持不变。
- **取值单一来源**：`src-tauri/src/ipc/constants/shell_outcome.rs`，经 `npm run codegen:ipc` 生成到
  `src/generated/ipc_constants.ts`（`SHELL_END_*` 对象）与 `python/app/ipc/generated_constants.py`（`SHELL_END_*` 常量）。
- **前端**：`src/features/chat/tool-output/shellOutcome.ts` 解析，卡片头部徽标由 `TerminalStatusTag.tsx` 显示，该行本身不渲染。
  没有该行的老会话按原逻辑回放（快照 `TerminalToolCall.legacyReplay.test.tsx` 锁定）；wait / kill 紧凑行也只认该行，
  不解读老的 `[command finished, exit_code: N]` 文本。
- **常驻会话的命令退出码**：Shell Integration 的结束标记 `ESC]633;D;stabledge;<code>[;<source>]BEL`。PowerShell 写
  `exact`（`$LASTEXITCODE` 的真实码）或 `collapsed`（只知道失败，码折叠为 1）；没有来源段（Bash、老脚本）按真实码处理。
  `collapsed` 对应 outcome 的 `code_source=collapsed`。
- **oneshot 补充说明**（`src-tauri/src/terminal/outcome/annotate.rs`，只补说明、不改退出码）：搜索类命令码 1 → `hint=no_match`；
  `git diff --quiet/--exit-code`、`--check`、`diff/fc` 码 1 → `hint=has_diff`；CMD 的单个 `&` → `hint=cmd_chain`；PowerShell 码 1
  （没有上述 hint）→ `code_source=collapsed`；码 0 但 stderr 行首出现强失败标记 → `suspected_failure=1`（标记表与门槛
  `SUSPECTED_FAILURE_MIN_MARKER_LINES=1` 见该文件）；PowerShell 另认错误记录行 `+ FullyQualifiedErrorId`（含
  `NativeCommandError` 的不算，常量在 `terminal/constants.rs`），`a; b` 里 `a` 的非终止错误由此标出。
- **PowerShell oneshot 状态旁路文件**（`routes/shell/oneshot_command/ps_status.rs`）：宿主为每条 PowerShell oneshot 建一个
  临时文件，路径经环境变量 `STABLEDGE_PS_STATUS` 交给脚本；收尾写「最后一条是否成功 + `$LASTEXITCODE`」，收尾没跑到
  （裸 `exit`）时由 `PowerShell.Exiting` 事件只写 `$LASTEXITCODE`。文件不进输出，读完即删；读不到按「不知道」处理。
  `annotate::powershell_status` 据此只补说明、不改退出码：退出码 0 而原生码非 0、非 -1 时，收尾没跑到 → `hint=bare_exit`
  + `suspected_failure=1`（命令里显式 `exit 0` 的不标）；收尾跑了且最后一条成功 → `hint=native_masked`（不算失败）。
  两种都另带 `last_native_code=<n>`（行内位于 `hint` 之后、`pattern` 之前），sidecar 紧跟 `[exit_code: 0]` 补一行
  `[last native exit_code: N; …]`，前端徽标分别为「疑似失败」（专门的悬停说明）与降色的「中途失败 N」。
- **错误回执**：`/secure/shell/execute` 超时（504）与进程没起来（500，消息 `spawn: …`）时，统一错误体顶层另带 `outcome`
  （`routes/shell/exec_error.rs`）；sidecar 只读这个字段，不再按错误类型名猜。
- **后台等待**（`terminal_background.py`）：送达正文同样以 `[shell_end]` 结尾；用户点 ✕ 为 `cancelled`，应用退出打断为
  `interrupted`（这两个取值由 sidecar 写，宿主不构造）；等待本身出错（宿主不可达等）时优先用错误体里的 outcome，没有就记
  `interrupted`。
- **出错立即唤醒**：后台那次 `/secure/terminal/wait` 带 `wake_on_failure: true`（前台 wait、focus 盯梢不带，行为不变）。
  新输出（去掉回显）里出现强失败标记 1 行、或 `error:` / PowerShell 错误记录累计 3 行（`WAIT_FAILURE_WAKE_MIN_LINES`，
  标记表见 `src-tauri/src/terminal/outcome/wait_failure.rs`）时提前返回，进程不动；回包带 `failure_line`（≤300 字符，
  只在这种情况下出现），outcome 为 `still_running` + `suspected_failure=1`（进程结束 / 命中 pattern / 命令跑完优先）。
  sidecar 送达「输出出现失败迹象：<行>」并记 error；游标前移，同一批错误不再唤醒。标记按行首认，所以给 agent 的文本里
  光标跳到下一行行首（列为 1 或省略的 CUP / HVP、CNL）按换行处理：ConPTY 在提示符加回显正好写满一行时就是这样换行的
  （`src-tauri/src/terminal/output.rs::strip_ansi_for_agent`）；写盘日志不受影响。
- **Agent 的 cd 失败只停本行**（Q-47，`process/powershell_utf8.rs::POWERSHELL_CD_GUARD`，只装在 Agent 的 PowerShell
  oneshot 与常驻会话前导里，用户终端不装）：`Set-Location` / `Push-Location`（含 cd、sl、chdir、pushd）的默认
  `-ErrorAction` 由 `$PSDefaultParameterValues` 给成 Stop，于是 cd 失败成为终止错误，这一行后面的语句不再执行。
  显式 `-ErrorAction`、非 Continue 的 `$ErrorActionPreference`、`.ps1` 脚本里的 cd、`try/catch` 都照写执行；
  `cd x 2>$null` 也会停（要继续请显式写 `-ErrorAction`）。停的是这一行，不是会话，也不中断 Agent 本轮：oneshot 退出码 1，
  常驻会话标记 `633;D;stabledge;1;cd_stopped`（`command_marker::SOURCE_CD_STOPPED`），会话照常接新命令。判据是
  `$Error[0]` 为 `ActionPreferenceStopException` 且错误 id 匹配 `POWERSHELL_CD_STOP_ERROR_ID`；oneshot 由
  `PowerShell.Exiting` 事件在状态文件写第三行 `cd`。outcome 为 `code=1` + `hint=cd_failed`（`code_source` 为
  `process` / `shell_integration`，不再标 `collapsed`）；sidecar 紧跟退出码补一行 `[cd failed, so the rest of this
  command line was not run; …]`（oneshot 与 wait 都补），前端红色退出码徽标带悬停说明「cd 失败，这一行后续命令未执行」。
- **Agent 的 CMD 常驻会话取真实码**（Q-44 B，`src-tauri/src/terminal/cmd_tracking.rs`，只管 Windows 上 Agent 自己开的本地
  CMD；用户开的 CMD、SSH、自定义 shell 不动，仍报 `command_done_supported=false`）：会话启动时注入环境变量 `__SE_B`、
  `__SE_D` 与带提示符标记的 `PROMPT`（`ESC]633;A;stabledge ESC\`）；Agent 写入的每条顶层命令前接 `%__SE_B%`，
  最后一条命令行末尾接 `%__SE_D%`，后者跑完输出 `633;D;stabledge;<code>;exact`，outcome 为 `command_done` +
  `code_source=shell_integration`。后缀接不上或跑不到时（`rem`、条件为假的 `if`、顶层 `for`、引号没配对、行尾 `& | < > (`、
  `^` 续行没收尾）改由「该回的提示符都回来了」判跑完，`code=none` + `code_source=unavailable`，sidecar 写
  `[command finished, exit code unavailable, check the output]`，后台送达写「读不到退出码；成败以输出为准」，绝不猜 0。
  命令还在跑时写进去的内容（如 `set /p` 的回答）原样发。Agent 读到的文本里剔掉两个记号与标记；**卡片（xterm）实时回显
  里用户会看到命令前后的 `%__SE_B%` / `%__SE_D%`**（Q-78 方案 C：0.4.5 起记号改短；旧长记号
  `%__SE_BEGIN%` / `%__SE_DONE%` 仍会被剥除，兼容含旧记号的日志和输出）。副作用：下一行的 `if errorlevel N`（运行时判定）看到 0，
  `%errorlevel%`（解析时展开）仍是上一行的真实码。
- **任务脚本节点**（Tauri command `task_node_exec_script`，`src-tauri/src/commands/task_exec.rs`）：返回的
  `TaskNodeExecResult` 另带 `outcome: ShellOutcome`（字段 snake_case，与 HTTP 回执同形）。正常退出为 `exited` +
  `code_source=process`；**超时不再返回错误**，而是 Ok + 超时前已产生的部分输出（照样脱敏）+ `reason=timeout`、
  `code=null`、`wait_secs=<上限>`，`exitCode` 只是占位的 -1。前端 `runners/script.ts` 先登记结果再抛
  `NodeRuntimeTimeoutError(wait_secs*1000, "node")`，引擎记成 timeout；run 记录的节点 `exitCode` 取 `outcome.code`
  （超时为 null）。起不来 / 等不到仍返回 `TASK_EXEC_FAILED`。

## 5. 事件状态查询命令（冷启动补读）

Tauri 事件是"瞬时"的，宿主 `emit` 可能早于前端 `listen`。为避免冷启动丢事件，
部分事件**必须配套**一个"状态查询命令"提供权威快照。登记在此节的命令与
§2 / §3 中对应事件信息同源，名称真相源见宿主 `src-tauri/src/commands/sidecar.rs`
与前端 `src/platform/commands.ts`。

### 5.1 `sidecar_lifecycle_state`

- **命令名**：`sidecar_lifecycle_state`（Tauri `#[tauri::command]`）
- **配套事件**：`sidecar_ready`（§2.3）、`sidecar_failed`（§2.4）、`sidecar_restarting`（§2.4.1）
- **宿主实现**：`src-tauri/src/commands/sidecar.rs`，读取
  `AppState::sidecar_lifecycle`（真相源：`src-tauri/src/state/sidecar_lifecycle.rs::SidecarLifecycle`）
- **前端调用点**：`src/app/shell/AppShell.tsx` 的 sidecar 观测 `useEffect`
- **返回形状**（tagged union，serde `tag = "status"`）：

```ts
type SidecarLifecycleSnapshot =
  | { status: "unknown" }
  | { status: "ready"; generation: number }
  | { status: "restarting"; attempt: number }
  | { status: "failed"; code: string; message: string; retryable: boolean };
```

- **契约**：
  - **可用性保证**：`AppState` 在 Tauri `setup` 内**同步** `manage`，`setup` 返回 Ok 前 WebView 不开始加载页面，因此前端任何 `invoke` 都不会命中"state 未注册"；`sidecar_lifecycle_state` 永远可响应，返回值最多是 `{ status: "unknown" }`（不会报错）。这一保证由 `src-tauri/src/app_lifecycle/setup.rs` 的 `setup_app` 直接 `?` 调用同步版 `AppState::initialize` 支撑，若未来被改回异步注册必须**同步修正**前端退避重试的次数与间隔。
  - **顺序契约**：宿主写 `sidecar_lifecycle` 与 emit `sidecar_ready` / `sidecar_failed` 必须由同一段代码触发，且**先写快照再 emit**；违反此顺序会让"事件回调里反查快照"拿到旧值。
  - **前端使用**：listen 注册完成后立即 invoke 一次本命令；若返回 `ready` / `failed`，以快照为准并无视后续重复到达的同值事件（当前事件只发一次；此约束在引入 sidecar 重启 / 重试后保留）。作为极端场景兜底，前端对本命令应叠加一层指数退避重试（当前实现：100ms / 200ms / 400ms 三次），保证即使可用性保证被意外破坏也只是"日志降级"而非静默丢失。

### 5.2 `window_get_system_theme` / `app_get_system_locale`

- **命令名**：`window_get_system_theme`、`app_get_system_locale`（Tauri `#[tauri::command]`）
- **配套事件**：`system_theme_changed`（§2.11，仅主题有持续变化事件；系统语言
  运行期不联动，切换需重启进程或前端重新查询）
- **宿主实现**：`src-tauri/src/commands/window.rs` / `src-tauri/src/commands/app_info.rs`
- **前端调用点**：`src/stores/themeStore.ts`（主题）、`src/i18n/detectLocale.ts::resolveSystemLocale`（语言）
- **返回形状**：均为裸 `string`——主题 `"light" | "dark"`；语言为 BCP-47 标签
  （如 `"zh-CN"`），取不到时为空串
- **用途**：修复"外观/语言 = 跟随系统"曾经的伪占位实现——旧实现分别依赖 WebView
  `matchMedia("(prefers-color-scheme: dark)")` 与 `navigator.language`，
  两者都只反映 WebView 运行时状态，可能与 OS 面板实际设置脱节；现改为宿主侧
  发起真实的系统查询（Windows：`DwmGetWindowAttribute`/注册表 `AppsUseLightTheme`
  经 `tauri::Window::theme()`；`GetUserDefaultLocaleName`）。

### 5.3 `mobile_relay_state_get`

- **命令名**：`mobile_relay_state_get`（Tauri `#[tauri::command]`，`src-tauri/src/mobile/relay_commands.rs`）
- **配套事件**：`mobile_relay_state`（§2.31）
- **返回形状**：与事件 payload 相同的 `MobileRelayStatePayload`；进程启动后未起过中转时为 `{ state: "disabled", code: null }`。
- **顺序契约**：宿主先写快照再 emit。
- **前端使用**：`src/features/mobile-companion/MobileRelayState.tsx` 先 listen，再 invoke 一次本命令。
- **配套开关**：`mobile_relay_set_enabled(enabled, scope_token)`（同文件）单独开关中转，默认开；返回 `MobileRelayUrl`
  （其中 `enabled` 即开关现值，`mobile_relay_url_get` 同样带出）。关闭时写账本 `relay_disabled`、断开控制连接并发
  `mobile_relay_state = disabled`，**不作废 rv**（重新打开沿用原 rv，已配对手机不用重新配对）；打开时若监听器在跑且
  门槛满足就重新起控制连接（`connecting` → `online`）。写账本失败返回 `MOBILE_RELAY_ENABLED_SAVE_FAILED`。

## 6. 目标态事件（当前未实现）

后续若有新的规划态事件，按本节追加，实现时再移动位置。

### 6.1 `inbox:changed`（预登记，宿主侧由 H1 实现）

- **来源**：宿主（H1，尚未实现）。协作收件箱某个会话有变化时发出（例如 collab 同步域落地新版本、聚合通知原地更新）。
- **发送方式**：待 H1 定；名称常量将登记在 `src-tauri/src/ipc/constants.rs` 的 `ui_events`，经 codegen 生成到前端。
- **作用域**：当前账号作用域。
- **典型监听方**：`src/features/inbox/`（0.4.7 的收件箱界面 / 悬浮 IM 窗）。0.4.5 前端只有 payload 类型与守卫，没有监听方。
- **现状（0.4.5）**：宿主实际发出的是 `inbox_changed`（§2.48，`src-tauri/src/sync/events.rs`）。前端常量 `INBOX_CHANGED_EVENT` 的值是 `"inbox:changed"`，和宿主对不上，前端目前没有监听宿主的这个事件。0.4.7 由 `messaging_changed` 统一取代，见 `docs/messaging/events-errors.md`。
- **前端现状**：事件名暂放 `src/features/inbox/core/constants.ts::INBOX_CHANGED_EVENT`（带 TODO，0.4.7 随 `messaging_changed` 统一处理，改为引用 generated）；守卫 `src/features/inbox/core/inboxChanged.ts`：不是对象、thread_key 不合规时忽略，source_kind 不认识时降级为 `unknown`。

```ts
interface InboxChangedPayload {
  source_kind: "share" | "im" | "oa" | "system" | "unknown";
  /** `<source_kind>:<会话 id>`，share 的会话 id 即 share_uuid */
  thread_key: string;
}
```

## 7. 新增事件模板

后续新增事件时，按以下模板追加：

````md
### `<event_name>`

- 来源：
- 发送方式：
- 作用域：
- 典型监听方：
- 触发时机：

```ts
interface XxxEvent {
  // ...
}
```
````

```

## 7A. TUI 桥（终端版 ↔ 宿主，不是 Tauri 事件）

对外公开版见 docs/桥协议.md：连接方式、每个方法的参数与返回、推送事件、帧、错误码、版本协商与兼容承诺都以那份为准
（方法表、事件表、错误码表和版本行由 `scripts/gen-bridge-protocol-doc.mjs` 从代码生成，`npm run check:bridge-doc` 核对）。
本节只记实现侧的说明，不再重复字段表。

终端版是 `tui/` crate 的二进制 `stabledge-tui`（`tui/src/bin/client.rs`，feature `client-bin`，不链宿主库），客户端逻辑在
库 `tui/`（`stabledge-tui-client`，只用 crossterm / ctrlc 等跨平台库）。客户端不走 Tauri IPC，经本机 TCP 连宿主的
TUI 桥（`src-tauri/src/tui_bridge/`）。名称常量两边各一份：宿主 `tui_bridge/protocol.rs`，客户端 `tui/src/protocol.rs`，
改名要两边一起改。

- **启动**：宿主每次启动都开桥（有没有窗口都开）。`agent-desktop --headless` 启动时不显示主窗口；第二实例带
  `--headless` 时单实例回调不去聚焦窗口（`tui_bridge/handoff.rs`）。`stabledge-tui` 是纯客户端（0.4.6 起，
  不链接宿主库、不在自己进程里起宿主），找宿主的顺序：已有能连上的桥 > 拉起同目录的纯终端宿主 `stabledge-host`
  > 拉起图形版的 `--headless`（Windows 上是同目录的 `agent-desktop.exe`；Linux 只拉起 `stabledge-host`，
  只用 `setsid`，不套 `dbus-run-session`、不套 xvfb），最多等 90 秒；
  `STABLEDGE_TUI_HOST` 指定时最优先。都没有就报错退出；`--no-spawn` 连不上就退出。原来的「内嵌宿主」与
  `gui_requested` 推送已去掉（桥协议 1.7.0）。`stabledge-tui --self-check` 在系统临时目录下建隔离根，带
  `--tui-self-check <隔离根>` 拉起同一个宿主做冒烟检查（约定见 `storage-locator/src/self_check.rs`）。
- **桥文件**：`<数据根>/tui-bridge.json`（`{version, port, token, pid, app_version}`，先写 `.tmp` 再改名，
  `tui_bridge/bridge_file.rs`）。Unix 上 `.tmp` 新建时就是 `0600`，改名后沿用；宿主 `RunEvent::Exit` 时只删 `pid` 是自己的那份。
  客户端查找顺序：`STABLEDGE_TUI_BRIDGE` > `STABLEDGE_E2E_DATA_DIR\StablEdge`（仅 debug 构建）> 系统数据根
  （`%APPDATA%\StablEdge` 等，各平台见公开文档 §2.1）。
  只听 `127.0.0.1` 的随机端口，拒绝非回环连接；`token` 每次启动随机生成。端口和令牌只在桥文件里，不进日志、
  不打印。`STABLEDGE_TUI_*` 是调试用变量，只在 debug 构建的 `--help` 里说明。
- **两个版本号别混**：桥文件里的 `version` 是桥文件格式版本（宿主 `tui_bridge::BRIDGE_FILE_VERSION`，客户端同名常量），
  只管 `tui-bridge.json` 的字段；线上协议版本是 `protocol::PROTOCOL_VERSION`（语义化版本），在 `hello` 应答里给出。
  协商在 `tui_bridge/version.rs`：`hello` 的可选参数 `client_protocol_version` 只比主版本号，谈不拢回
  `PROTOCOL_TOO_OLD` / `PROTOCOL_TOO_NEW`（`error` 另带两个版本号）后断开；客户端（`tui/src/handshake.rs`）据此给出
  「升级哪一边」的提示，不自动重连。`version_tests.rs` 核对公开文档里的版本行与常量一致。
- **线上格式与握手**：见 docs/桥协议.md §2、§4.1。实现侧补充：
  - `hello.login` 的档位宿主编译期从 `src/api/auth/constants.ts` 的 `SESSION_DURATION_OPTIONS` / `DEFAULT_SESSION_DURATION_DAYS`
    读，与图形版同一份，解析失败退回 `[7, 30]` / 30（`tui_bridge/session_days.rs`）；老宿主没有这一项，客户端按 `[7, 30]` / 30 兜底。
  - `auth.status` 不含任何服务器地址。`company_name` 取自本宿主进程里终端登录时选中的企业（凭据快照、钥匙串会话、
    企业 JWT 里都只有 uuid）；图形版登录的会话、宿主重启后或企业对不上时省略。
  - `auth.status` 没登录时带可选 `restore`（`pending` / `none` / `failed`，`tui_bridge/restore_state.rs`）：启动恢复登录由隐藏的前端做，
    宿主只旁记——前端 `auth_load_session` 读到会话记 `pending`、没有记 `none`、读失败（凭据库不可用，Linux 上钥匙串没有、锁着）记 `failed`，
    `auth_clear_session` 成功记 `none`；两个命令的接口不变。还没读过时第一次取 `auth.status` 看一次 `system.db` 的当前身份，没有记
    `none`、有（或读不了）记 `pending`，之后只读内存。`restore` 变了不推 `auth_changed`。终端版启动和重连时 `none` / `failed` 不等，
    直接出登录页；`pending` 或老宿主没有这一项时照旧最多等 20 秒（`tui/src/startup.rs`）。
    纯终端宿主（`stabledge-host`）没有前端，由宿主自己恢复（`tui_bridge/session_resume.rs`，判定在 `session_resume_rules.rs`；
    起桥时 `auth_watch::spawn` 起一次，终端里解开钥匙串后再起一次，同一时间只跑一个）：读当前身份槽位的会话（与
    `auth_load_session` 同一份 `commands::auth::load_stored_session`）→ `op=refresh` 续期、换到的令牌马上写回 → `op=companies`
    按当前身份的 `tenant_id` 选企业（对不上只有一家用那家，没有企业装个人会话）→ `op=me` 补真名 → 与终端登录同一份 `finish`
    装会话，装好由 `auth_watch` 轮询推 `auth_changed`。连不上（网络错、5xx）隔 5/15/30 秒重试，仍不行记 `failed`、会话留着；
    被拒、要改密码、企业停用或对不上清会话（被拒、企业问题连当前身份一起清）记 `none`。broker 里已有会话就不恢复。
  - `auth.status`（以及 `hello.auth`、登录完成的应答）的 `credential_store` 取自 `security/keyring/backend.rs::credential_backend()`
    （`tui_bridge/credential_store.rs` 拼形状）。存放处在启动步骤 `InitHostLogging` 里定一次、整个进程不变。两平台的文件布局是同一份
    `file_vault`（`<凭据目录>/<转义后的服务名>/<条目名 SHA-256>.json`，一个条目一个文件，先写临时文件再改名），存储域都是
    `machine.keyring_file_vault`（布局见 data-lifecycle），权限层各按平台；文件不加密。退出登录删条目即删文件，目录空了也删；
    Windows 文件与凭据管理器不互相迁移；Linux 两边互相接（`backend/mirror.rs`，见下）。
    - Linux（12-02「有钥匙串就存钥匙串，没有才存文件」）：图形版不探测、照旧走系统钥匙串（锁着照旧走解锁流程）。无窗口宿主
      （纯终端宿主或 `--headless`）启动时探一次（超时算 `NoService`，全进程一次并记一行日志：档、原因、毫秒数、选了 system 还是
      file）：坐在本机桌面前（`host::environment::gui_session`：有显示器、不是 SSH）用 `availability::probe`，`NoService`、`NoDefaultKeyring` 改存文件、
      `Locked` 仍存钥匙串；其余（SSH 含 `ssh -X`、纯控制台）用 `availability::probe_running_only`（不按需拉起），不是 `Usable` 就改存文件
      （`<config_dir>/credentials/`，目录 0700、文件 0600、读前核对属主与权限），宿主日志写一行「系统钥匙串此刻不能用，凭据保存在
      <路径>」。两种存放处都装 `backend/mirror.rs` 的构造器把两边接起来：换了存放处读得到另一边的凭据，不用重新登录；退出登录
      两边一起删。卸载软件包不删。
    - Linux 在终端里解钥匙串（Q-323 甲，`backend/terminal_unlock.rs`）：纯终端宿主改存文件且不在本机桌面前时，启动定一次
      `UnlockOffer`：锁着且服务有 GNOME 私有接口（内省问不到按有）或没在跑但总线能拉起 → `terminal`，锁着但没有该接口 →
      `unsupported`。没登录时 `credential_store` 带 `keyring_unlock`。桥方法 `auth.keyring_unlock`（`tui_bridge/keyring_unlock.rs`）
      在阻塞线程里把密码经 `UnlockWithMasterPassword` 交给默认钥匙串，再只问在跑服务定解没解开；连错按 `tries.rs` 冷却；
      成功后 `mirror::forget_unusable` 清掉「不能用」记录、后台补删待删账本、跑一次 `session_resume`；存放处仍是文件。密码
      在宿主里放 `Zeroizing`，不进日志和错误。非 GNOME 只能重新登录（丙）。
    - Windows（`backend/choose_windows.rs`）：用 `CredReadW` 读一个不存在的探测条目（`<服务名>/credential-store-probe`，只读、不写），
      只有返回 1312 `ERROR_NO_SUCH_LOGON_SESSION`（SSH 密钥登录、WinRM 这类没有凭据集的会话）才经
      `keyring::set_default_credential_builder` 改存文件（`%LOCALAPPDATA%\<数据目录名>\credentials\`；权限层 `file_perms_windows`：
      目录与文件属主本人、DACL 受保护且只给本人和 SYSTEM，读前核对、不符拒读不修），并在宿主日志里写一行「未检测到可用的
      凭据管理器，凭据保存在 <路径>」。探到别的错误码照旧用凭据管理器、照旧报错；交互式登录除那一次探测外不变。不用 DPAPI。
      卸载 `--purge-credentials` 整个删掉该目录。
  - 文件后端上会话写不进文件不拒登录、续期也照常换上新会话（`credentials::KeyringSessionSink::persist` 经
    `security/keyring/backend/unsaved_session.rs::keep` 放行，会话只在宿主内存里），`credential_store` 带 `session_saved: false` 与
    `save_error`（`insecure` / `no_space` / `not_writable` / `write_failed`；Linux 上 ENOSPC 归 `no_space`，EACCES / EPERM / EROFS 归 `not_writable`；Windows 上 ERROR_DISK_FULL、ERROR_HANDLE_DISK_FULL 归
    `no_space`，拒绝访问、写保护归 `not_writable`，ACL 不符归 `insecure`，超时等其余归 `write_failed`）；之后落盘成功、退出登录、
    换账号时清掉。系统凭据管理器上照旧报错。两平台形状相同。
- **方法的实现口径**（参数与返回见 docs/桥协议.md §4）：
  - `auth.login` 不接受服务器地址；`session_days` 原样作为 UB 登录的 `refresh_ttl_days`。能选的企业口径同图形版
    `authLogin.ts::selectableCompanies`：两个 uuid 非空、`status` / `company_status` 下发了就必须是 1、按企业 uuid 去重留第一条
    （`tui_bridge/login_companies.rs`）；只剩一家直接完成登录、不回 `needs_company`，一家都没有回 `NO_COMPANY`。
  - `workspaces.open` 不改图形版窗口当前项目。
  - `thread.model.set` 的 `effort` 按新模型的 `thinking_efforts` 校验，不在表里（或模型没有档位）回 `BAD_REQUEST`；通过后记在
    对话上（与图形版同一个 `meta_json.reasoning_effort`）。
  - `turn.send`：对话不存在就先建；模型取参数 > 这条对话记下的 > 第一个可用的；思考强度取参数（校验同上并记到对话上）>
    对话记下的（在档位表里时）> 模型默认档；`mode` 及计划卡 / Complex 续跑的附带参数见下「会话模式」，应答另带 `mode`。`turn.approve` / `turn.answer` 原样返回 sidecar 的 `{success}`，`turn.abort` 返回
    `{found, accepted, final_state}`（以前这里写的 `{}` 不对）。
- **`models.list` 的 `items`**（字段见公开文档 §4.11）：按 DAB 目录顺序、只留 `keys` 里的；目录没有的 key
  （sidecar 较旧、目录没取到）补一条只有名字的（`display_name` = key、`thinking_efforts: []`）。来源是 sidecar
  `GET /api/v1/settings/model-keys` 新增的 `data.models`（DAB 目录项原样透传），宿主只按字段名整形：不认厂商、不按 key
  前缀分组，`group` 目录里有才带。默认档是目录项的 `thinking_effort.id`，没有就取 `is_default` 的那一档；`access_scope`
  在顶层或 `capabilities` 里都认。目录里没有这个模型或没给档位表时，档位只做格式检查（不拦）。
- **`capabilities.list`**（字段见公开文档 §8.2）：某类读取失败就是空数组（失败只记日志）。`id` 是功力包 id、技能名、
  插件 id、MCP 服务器名、CLI 名；MCP 工具是只读快照，不拉起服务器。可用性口径照图形版「/」菜单
  （`tui_bridge/capabilities_shape.rs`），差别：不合并企业封存技能、工作区插件不细查 `ui.workspace` 授权、
  不按会话模式把 MCP / CLI 标为不可用。
- **推送事件**（字段见公开文档 §5、§6）：
  - `stream` 原样转发本连接发起的那一轮的 `agent_stream` 帧（§2.1），按 `stream_id` 过滤。
  - 推 `turn_end` 时宿主已把这一轮写进对话记录（复用 `commands/agent/headless.rs` 的事件归并），并广播对话变更，
    图形版能看到同一条对话。
  - `update_policy` 走进程内广播（`tui_bridge/broadcast.rs`），发给所有已认证连接。
  - `manage_changed {kind, id?}`（方案 C t1c，常量在 `tui_bridge/protocol_manage.rs::events`）：管理面的写操作（技能 / MCP / CLI
    启停、信任、配置、密钥等）成功后由 `tui_bridge/manage/mod.rs::notify_changed` 经同一路进程内广播发给所有已认证连接
    （含发起的那条）；`kind` 是 `skill` / `mcp` / `cli`。图形版在自己的页面里改不发本事件。客户端收到后重拉 `manage.list`（面板开着时）
    并丢掉「/」菜单缓存的 `capabilities.list`；老客户端不认识，按未知事件忽略。
  - `auth_changed`（广播，`tui_bridge/auth_watch.rs`）：起桥后每 2 秒（`POLL`）取一次 `auth.status` 同一份结果——只读内存
    （`credential_broker.snapshot()` 的会话锁 + 本进程记的企业名），不读钥匙串、不读磁盘——「是否登录 + `username` +
    `company_uuid`」和上次不同才推，第一次只记不推；`data` 同 `auth.status`。终端版收到后：没登录回登录页，换了人收起当前对话、
    按新账号重拉（`tui/src/auth_sync.rs`、`tui/src/app/sync.rs`）。多窗口规则见 `docs/tui/多窗口.md`。`auth.logout` 做完
    马上强制推一次（`auth_watch::check(force)`）；轮询与它共用「上次看到的」和同一把锁，不会重复推、也不会晚到一份旧状态。
  - `auth.logout`（`tui_bridge/logout.rs`，协议 1.3.0）：调图形版退出登录同一批宿主实现，命令接口不变——
    `commands/auth/sign_out.rs::clear_stored_session`（即 `auth_clear_session`，删钥匙串 / 凭据管理器或本地凭据文件里的会话）→
    `sync_deactivate` → `credential_session_revoke(reason="user logout", notify_server=true)` → `sign_out::clear_identity`（即
    `auth_clear_active_identity`，作用域变了发 `account_scope_changed`、`source_window` 为 `tui`，开着的图形版窗口据此重载）→
    推 `auth_changed`。和图形版只差顺序：先删会话，删失败（不是延后）就回 `LOGOUT_FAILED`、别的都不动；删掉之后的步骤出错
    也回 `LOGOUT_FAILED`，但照样推。没登录（broker 无会话且 `system.db` 无当前身份）回 `{cleared: "none"}`、不推。只有 Linux 上钥匙串锁着、记进待删账本时回 `deferred`，Windows 上不会。
- **更新策略**（`tui_bridge/update_policy.rs`）：图形版的强更弹窗在前端，无窗口宿主里没人看得见，所以桥自己查：同一个公开接口
  `GET {DAB}/api/v1/desktop/updates/policy`（不带用户凭据），`target` / `arch` / `os_version` 的算法与 `src/api/updateTarget.ts` 一致，
  DAB 地址取登录同一张内置表。起桥后查一次，之后每 6 小时查，失败 10 分钟后重试并沿用上次结果；自检模式不查。
  失败且手里没有上次结果时 `update` 为 `{check_failed: true}`（变了照常广播 `update_policy`，查到后清掉）；终端版状态栏放得下时
  灰字「暂时查不到新版本，稍后会再试」，不挡操作。老客户端缺 `latest_version` 当没有新版。
  `update` 为 `{force_update, latest_version, download_url}`，只在 `update_available == true` 且带版本号时给；`download_url` 取策略的
  `download_page_url`（须 https；DAB 现在没有这个字段），没有就用图形版「打开下载页」的地址（编译期从
  `src/api/updatePolicyConstants.ts` 的 `UPDATE_DOWNLOAD_PAGE_URL` 读）。强制更新时宿主直接拒绝 `turn.send`（`UPDATE_REQUIRED`，
  `message` 是「需要更新到 x.y.z，请下载新包：<地址>」）；客户端状态栏红字「必须更新到 x.y.z」、不发消息并出卡片（命令
  照常可用），不强制时状态栏灰字「有新版本 x.y.z」。
- **界面语言与文案**（约定见 `docs/tui/终端版多语言约定.md`）：`hello` 应答带 `ui_locale`（`tui_bridge/locale.rs::current`，
  复用 `title_i18n::current_tag` 读 `ui.locale`，`system` 时取系统语言）；图形版 `ui_pref_set` 写 `ui.locale` 成功后调
  `tui_bridge::locale::on_preference_set`，更新宿主渲染语言并广播 `ui_locale_changed {ui_locale}`，客户端 `set_locale` 后下一帧重绘。
  桥给用户看的错误带 `message_key`（完整键，如 `tui:bridge.notLoggedIn`）和 `params`（字符串对象），`message` 是宿主按当前语言
  渲染好的同一句（`tui_bridge/text.rs::localized` / `render`）；客户端有键就按自己的语言渲染（`msg::RemoteError` 的 `Display`）。
  `capabilities.list` 的 `reason` / `tag` 由宿主按当前语言渲染成文字再返回。
  plan-c-t1b 起 `ui_locale_changed` 不再只在图形版里编：纯终端宿主的 `ui_locale.set`（`tui_bridge/locale_set.rs`，与图形版
  `ui_pref_set` 同一个写入函数 `commands/ui_preferences.rs::write_preference`）写完也经 `on_preference_set` 广播；换账号后
  （`tui_bridge/auth_watch.rs`）按新账号的 `ui.locale` 重新算语言，和之前不同才广播。图形版宿主不列 `ui_locale.set`，调到回
  `TUI_BRIDGE_UNSUPPORTED`。终端版 `/lang`（`tui/src/account_cmds.rs`）。
- **账号与密钥入口**（plan-c-t1b，公开流程见 `docs/桥协议.md` §8.4～§8.8，错误码 `docs/error-codes.md` §73）：方法分派在
  `tui_bridge/account_dispatch.rs`，常量在 `protocol_account.rs`，每连接的状态（协商出的客户端版本、挂起的改密登录、密钥卡登记表）在
  `conn_account.rs`。按客户端版本分流一律比 `CLIENT_PROTOCOL_SECRET_CARDS`。
  - 改密 `auth.change_password`：PENDING（`password_change.rs`，登录挂起在连接上）→ HOST（`password_change_host.rs`，宿主会话带改密
    标志，经 user-first 租约改，会话没保留时只在本地撤销并立即推 `auth_changed`）；发送与结果分类在 `password_change_relay.rs`。
  - 密钥卡：`turn.rs` 的 `absorb` 里登记（`secret_cards.rs::observe`），`turn.answer` 经 `secret_cards.rs::merge` 收口，这一轮结束或断线
    `release`；`question.secret_submit` 在 `secret_cards_exec.rs`，作答前抢手机端的锁（`mobile::secret_input::claim` / `settle`）。
    `plugin_activation` 与图形版命令共用 `commands/plugins/activation.rs::plugin_thread_activate_inner`（已去掉 gui 门控）。
  - 个人令牌 `forge.token.url` / `forge.account.add`：`forge_token.rs`，登记走 `forge::accounts::add_account`，令牌只进 OS Keyring。
  - 往前翻页：`threads.messages` 带 `before` 时走 `commands/storage/tui_threads_page.rs`（游标不透明，`r1.` 逐段行 / `l1.` 旧格式）。
  - 客户端：拉起的宿主被锁挡回（退出码 75）时按 0.5 / 1 / 2 / 4 / 8 秒退避重新拉起，5 次后放弃
    （`tui/src/bridge/spawn_backoff.rs`，启动阶段 `bridge.rs::wait_for_host` 和断线重连 `reconnect.rs` 共用）。
- **断开**：连接断开时先停掉它发起的专注（广播 `focus_stopped{reason:"disconnected"}`），再中止它发起、还没结束的轮次（含专注自动轮次）。
- **错误码**：完整列表与「客户端怎么处理」见公开文档 §7（从 `protocol.rs` 的 `codes` 生成）。实现侧补充：
  `STORAGE_FAILED` 只有 `thread.model.set` 回，`turn.send` 读写记住的思考强度失败只记日志、按模型默认档跑；
  `LOGIN_THROTTLED` 的 `retry_after_seconds` 供客户端倒计时，不从文案里取数字；`MODE_UNSUPPORTED` 见下「会话模式」。
  专注的 `FOCUS_*` 码见下「7A.1 专注」。`TURN_BUSY`（同一对话正在别处跑一轮，写库前按对话占位）见 `docs/error-codes.md` §3.1。
  终端版只给用户看 `message`，不显示错误码。宿主命令返回的错误照搬原 code（登录链路除外，见下）。
- **会话模式**（`tui_bridge/mode.rs`，客户端 `tui/src/mode.rs`，名字两边各一份）：终端能发四种，签名与图形版
  `modeFromSignature` / `canonical_mode_signature` 同一套：

  | 线上 `mode` | 对话签名 `mode_signature` | 发送时的 `SendMessageRequest` |
  |---|---|---|
  | `agent_lite`（缺省） | `agent:lite` | `chat_mode=agent`、`harness=false` |
  | `agent_complex` | `agent:complex` | `chat_mode=agent`、`harness=true` |
  | `chat` | `chat` | `chat_mode=chat` |
  | `plan` | `plan` | `chat_mode=plan` |
  | `task`（别名 `task_builder`，支2a 起可发） | `agent:task_builder` | `chat_mode=agent`、`harness=false`、`task_builder=true`，宿主补 `task_builder_context`；改图在桥里执行（见下文 `task.graph_changed`） |
  | `focus` | `agent:focus` | 终端不带 `mode` 时不发；专注走 `/focus` |
  | `team`（只读） | `agent:team` | 不发，`MODE_UNSUPPORTED` |

  - 这条对话正在专注（runner 登记表里有会话）时不走下面这套，应答 `mode` 为 `focus`，见「7A.1 专注」。
  - 选哪种：参数 `mode` > 对话记下的签名 > 缺省 `agent_lite`（没发过、老格式签名、认不出的都按缺省）。办公室对话不管参数
    一律拒绝；专注对话不带 `mode` 也拒绝（按缺省发会把签名静默改成 Lite）。认不出的 `mode` 回 `BAD_REQUEST`。
    发出后宿主把签名记到对话上（同图形版），`threads.list` / `threads.messages` 的 `mode` 就是它反查的线上名
    （没记过为 `null`）。
  - 附带参数（给计划卡 / Complex 续跑用，同图形版 `sendDispatch.ts::startAgentStream` 的同名字段）：`plan_context`（任意 JSON，
    原样透传）、`harness_resume`（布尔，只许 `agent_complex`，否则 `BAD_REQUEST`）、`harness_plan_id` / `harness_revision`（续跑哪份方案）、
    `display_text`（非空字符串：落库的用户气泡显示这句，发给模型的仍是 `text`）、`todos`（`[{content, status}]`，
    `status` 只认 `pending` / `in_progress` / `completed`，最多 200 项）。类型不对回 `BAD_REQUEST`。
  - 客户端：`/mode` 浮层（五项带说明，文案复用 `chat:mode.*`）、`/mode lite|complex|chat|plan|task`、`Ctrl+P` 轮换；状态栏模型名左边显示当前
    模式。切换只在下一次发送生效；切过还没发的按对话记在内存里（同图形版 `modeByThread`），打开对话时优先用它，其次
    `threads.messages.mode`，新对话回到 Lite。离开正在跑的 Complex 先在运行状态行确认一次（Enter / Y 确认，Esc / N 留在
    Complex；图形版是弹窗）。办公室对话只读，不许切、不许发；专注中不许切（钩子 `App::focus_active`，专注分支接）。
    按 Complex 发的一轮正常结束、流里却没见 `harness_plan` 帧（sidecar 开关没开或复杂度门槛没过，静默按 Lite 跑），
    轮末提示「本轮按 Lite 执行」。
- **待办条**（客户端 `transcript/todo.rs`、`ui/todo_bar.rs`）：`todo_update` 帧照旧进对话流；轮次进行中、这一轮的待办还有
  没完成的项时，输入框上方停靠一行 `≡ 待办 2/5 · ▸ 当前项`（当前项取 `activeForm`，没有用 `content`，按显示宽度截到
  84 格），对话流里的那块不重复画；轮次一结束就收回对话流。和图形版不同：图形版取整条对话最后一份待办、
  跨轮次停靠。审批 / 提问卡、浮层占着停靠位时待办条让位。`Ctrl+O` 优先级：展开着的审批卡 > 停靠的待办条
  （展开 / 收起列表，最多露 8 项）> 最近的工具组。不支持点击展开（不抓鼠标）。Complex（harness）不发 `todo_update`，没有待办条。
- **Complex 方案**（宿主 `tui_bridge/harness.rs` + `harness_shape.rs`，客户端 `tui/src/harness/`、`app/harness.rs`、
  `ui/harness_bar.rs`、`ui/harness_card.rs`；字段见公开文档 §4.19、§4.20、§6.4）：
  - `harness.active {thread_id}` → `{harness}`：宿主经图形版同一个代发命令 `commands/sidecar.rs::sidecar_json_request` 调
    sidecar `GET /api/v1/agent/harness/active/{thread_id}`（`public_snapshot`，只有 id、修订号、生命周期、当前步骤），标题和
    步骤表取对话里落盘的方案段（`segType == "plan"`、`metadata.plan.plan_id` 对得上）；`interrupted` 照图形版
    `harnessStop.ts::mergeStopKind`。sidecar 404 或 `data: null` 都回 `harness: null`。
  - `harness.abandon {thread_id, harness_id, revision}` → `{harness}`：调 `POST /api/v1/agent/harness/abandon`（同图形版
    `postHarnessAbandon`，body `{thread_id, plan_id, revision}`）。sidecar 409 → `HARNESS_STALE`（`tui:harness.stale`），404 →
    `NOT_FOUND`（`tui:harness.notFound`），其他失败 → `HARNESS_FAILED`（`tui:harness.failed`，带状态码）。权威状态只在 sidecar，
    宿主不另存，也不改落盘的方案段（图形版下次打开对话时按自己的口径刷新）。
  - 续跑不加方法：`turn.send` 带 `mode: agent_complex`、`harness_resume`、`harness_plan_id`、`harness_revision`（客户端
    `TurnSendExtras` 新增后两个字段）。正文用 `chat:harness.resume.continue`，同时作 `display_text`（sidecar 续跑不看正文，
    宿主要求正文非空）。修订号过期时 sidecar 回 409（分类 `harness_stale_revision`），这一轮以出错结束。
  - 停靠条：`harness_plan`（整份换掉，首步记为进行中，同 `streamHarness.ts::handleHarnessPlan`）、`harness_checkpoint`
    （同一 `plan_id` 才认：修订号、生命周期、当前步骤状态、执行子任务）、`executor_todo_update`（按 `parent_todo_id` 记子任务）、
    `todo_status`（按 `todo_id`，没有按 `index`）、`harness_summary`（收起）投影成输入框正上方一行
    `≡ 方案 2/5 · 标题 · ▸ 当前步骤 / 子任务  执行中`；只在轮次进行中、`lifecycle` 为 `active` 时露出。停靠卡片和待办条
    挤在它上面，模型 / 帮助浮层仍占整个对话区。状态标签复用 `chat:plan.status.executing`、`chat:plan.todo.*`。
  - 「继续 / 放弃」卡：打开对话、按 Complex 发的一轮结束（或续跑被拒）后调一次 `harness.active`，`resumable` 且 `active`
    就停靠一张卡（标题、说明、按钮复用 `chat:harness.resume.*`；本连接上中止或出错收尾的记为中断）。输入框空着、没有
    审批 / 提问卡和浮层、没有在跑的一轮时：Enter 继续、Ctrl+X 放弃、Esc 收起。放弃回 `HARNESS_STALE` 时提示
    「已按最新状态刷新」并重新 `harness.active`，`NOT_FOUND` 收起卡片；图形版同时动同一份方案时以宿主回的为准。
    卡片在时 `App::complex_running` 为真，切走 Complex 先确认。
- **计划模式方案卡**（客户端 `tui/src/plan/`、`transcript/plan.rs`、`app/plan.rs`、`ui/blocks/plan.rs`；宿主落盘
  `commands/agent/headless_plan.rs`、`commands/storage/plan_segments.rs`；口径对照图形版 `PlanCard.tsx` / `planActions.ts` /
  `planHelpers.ts`，见 §2.1.3）：
  - **状态机**（`plan.status`，同 `PLAN_STATUS`）：`plan_done` 进来是 `awaiting_confirmation` →（确认执行）`executing` →
    （执行轮正常结束）`handed_off`；执行轮中止 / 出错回到 `awaiting_confirmation`；修改产出的新方案带 `supersedes`，旧方案置
    `superseded`。Complex 方案（带 `harnessResume`）的进度由 checkpoint 推进，收尾不改它；没有 `harnessResume` 的 `executing`
    一律按 `handed_off` 显示。`completed` / `abandoned` 只显示，终端不产生。
  - **确认执行**：同 `executePlan`——切到 Agent Lite，`turn.send` 正文是 `original_request`（空时用与 sidecar / 前端逐字一致的
    兜底句），`plan_context` 是方案原样、卡上有答案时 `answered_questions` 换成卡上答案（题面 → 去首尾空白的答案），
    `display_text` 是 `chat:plan.executeDisplay`。发之前卡先置 `executing`，发不出去回退。
  - **修改方案**：同 `buildRevisePlanContext`——切到计划模式，正文是修改意见，`plan_context` = 旧方案 + 合并后的
    `answered_questions`（卡上的优先）+ `intent: "revise"` + `revise_of: 旧 plan_id`。
  - **待定问题**：逐条回答，答案只在本地（同图形版卡片本地状态），执行 / 修改时才带上；全部答完才能执行。
  - **键位**（只在方案卡拿着焦点时生效：没有在跑的轮次、没有审批 / 提问卡、没有浮层、卡没收起、对话流里最后一张方案卡
    还在待确认；输入框里有字时 Enter 照常发消息）：Enter 执行（还有没答的题时开始回答第一道）、↑↓ 选题、Tab 回答选中的题、
    Ctrl+R 写修改意见、Esc 收起（收起后输入框为空时 Enter 展开）。回答 / 修改时 Enter 提交、Esc 取消。
  - **停靠与收尾**：`plan_done` / `await_user_confirm` 展开卡、回到第一题；轮末按本轮 `plan_execute_started` 的方案 id 收尾；
    本轮没给出方案就收起旧卡。打开对话时只有最后一轮里的待确认方案展开。同一 `plan_id` 在终端对话流里只占一张卡
    （执行副本、步骤变化原地换进，答案保留）；图形版是每段一张。
  - **无窗口落盘**（终端版和渠道无窗口轮次共用，形状同前端 `segmentPersistence`）：`plan_done` → `seg_type = "plan"`，
    `content` 为方案的历史文本（同 `planToHistoryText`），`metadata.plan` 为方案对象；`plan_execute_started` → 再追加一段
    `executing` 副本，`metadata` 另带 `planExecutionId`；`todo_update` → 每轮一段 `todo_list`（`content` 空，`metadata.todos`），
    `todo_delta` 按 todo id 并进本轮的方案段；`harness_summary`（非空才记）→ `seg_type = "harness_summary"`，
    `metadata.planId`（缺省 `"plan"`），按 `planId` 覆盖。轮末：本轮执行副本中执行中、非 harness 的按成败写 `handed_off` /
    `awaiting_confirmation`；跨轮次的标记（`supersedes` 指向的旧方案置 `superseded`，执行成功后被执行方案的早先各段由
    `awaiting_confirmation` / `executing` 置 `handed_off`）在本轮落盘之后按修订号补写，冲突重试 3 次，失败只记日志。
    `threads.messages` 的方案段另带 `plan` 字段（`metadata.plan` 原样），客户端据此回放。
  - **已知差别**：宿主落盘的用户段不带 `planContext` 元数据；`todo_delta` 只并本轮的方案段；方案段不进宿主拼的模型历史
    （历史由 sidecar 侧取）；渠道里被中止的轮次按成功收尾。
- **登录用哪台服务器**（`tui_bridge/servers.rs`）：和图形版同一张内置表——编译期收进 `src/api/auth/serverRegistry.ts`
  的 `_K` / `_B`（`encrypt-servers.mjs` 换表后重新编译即跟着换），按表序探活（同图形版 `HEALTH_PATHS`），第一台能通、有
  `agentUrl` 且 UB 源站在凭据白名单里的用。地址不回给客户端、不进错误信息和日志。
- **登录防爆破**（`tui_bridge/login_guard.rs`）：账号或密码被拒一律 `LOGIN_FAILED`「账号或密码错误」，不转述服务端
  说明；服务器限流（UB 4222 / HTTP 429 / 带等待时间的拒绝）按服务器给的时间冷却（`details.retry_after_seconds` >
  `Retry-After` > 60 秒）；宿主进程内连续失败递增冷却（第 5 次失败锁 30 秒，之后每次翻倍，封顶 300 秒，与服务器的取
  较长者，不分账号，登录成功清零），冷却中直接拒绝、不发请求。连不上服务器、服务端 5xx、后续
  步骤失败各有一句不带地址的提示。
- **专注（客户端）**：宿主侧见下面 §7A.1，协议草案见 `docs/tui/专注-桥协议草案.md`，客户端代码在 `tui/src/focus/`、
  `tui/src/app/focus*.rs`、`tui/src/ui/focus/`，线上结构在 `tui/src/protocol/focus.rs`。客户端的约定：
  - 能力只认 `hello.focus`（缺失或不是对象 = 宿主不支持，`/focus` 提示更新）；每次打开浮层前再调一次 `focus.capabilities`
    （老宿主报错就沿用 `hello` 的）。`max_terminals` 只管终端，`max_targets` 只管屏幕 / 窗口，追加时扣掉已在盯的。
  - `focus.pick` 是**异步**的：客户端发出后不等，界面照常响应；回包按请求 id 在主循环里收（其余不认识的应答丢掉）。
    Esc 只放弃本地等待，小窗由宿主自己收。`focus.pick` / `focus.start` 的参数另带 `client_pid`，Windows 上再带
    `console_hwnd`（本控制台窗口），供宿主算自激排除、排除终端版自己的窗口。
  - `focus.start` 时没有对话就先 `threads.create`。`FocusStatus.watches[]` 可选带 `target` / `regions`，有就给
    `/focus edit` 当 `initial`，没有用客户端本地记下的；同一目标只改屏蔽裁切走 `focus.update`，小窗里换了目标就
    `focus.add` 新的再 `focus.remove` 旧的。
  - `focus_turn_started` 的流 id 取 `stream_id`，没有就用 `turn_id`；`images` / `terminals` 是数组或数字都行。
    客户端没有在跑的轮次时把它当成当前轮（之后的 `stream` / `turn_end` 照常处理），对话流里插一条「⟳ 专注自动轮」标记。
  - `focus_status` 按 `thread_id` 过滤（空 = 当前）；新丢失的目标在对话流里提示一次，专注条上一直标着。
  - `focus_stopped.reason` 认 `requested` / `disconnected`，其余显示通用的「专注已结束」；目标丢失不停专注，只走 `lost`。
    `FocusStatus.requirement` 为 `null` 时当空串；`focus.pick` 回 `{status:"cancelled", reason:"timeout"}` 时提示
    `tui:focus.pick.timeout`。客户端刚连上或切换对话时不查 `focus.status`，专注状态只来自 `focus.*` 应答和
    `focus_status` 推送（发起专注的连接一断 runner 就停专注，重连后不会留下没显示的专注）。
  - 错误先用应答里的 `message_key` + `params` 本地渲染，再按专注错误码取 `tui:focus.error.*` / `tui:focus.pick.*`，
    最后才用 `message`。客户端解析的 `error` 字段：`code`、`message`、`message_key?`、`params?`（字符串表，数字按 JSON 文本收）。
  - 专注中客户端挡住 `/use`、`/new`、`/open`、`/login`（会换掉当前对话），不能切模式；输入框为空时连按两次 Esc 结束专注。
- **手机随行**（`tui_bridge/mobile.rs`，客户端 `tui/src/mobile/`、`app/mobile.rs`、`ui/overlays/mobile_panel.rs`）：
  - 方法 `mobile.status`、`mobile.set_enabled {enabled}`、`mobile.pair.start`、`mobile.pair.cancel`、`mobile.devices.revoke {device_id}`。
    全是包装：调 `mobile/commands.rs` 里从图形版命令拆出的内部函数（`status_of`、`set_enabled`、`start_pairing`、
    `cancel_pairing`、`revoke`），图形版命令改为调同一个函数，配对、令牌、账本不另写。开关和移除在桥里签当前账号的
    scope 令牌再取 `account_write_guard`（操作名 `tui_mobile_set_enabled` / `tui_mobile_device_revoke`）。
  - 生产开关就是图形版「手机端 Beta」那一个（账号目录 `mobile/companion.json` 的 `beta_enabled`，`mobile::feature::beta_enabled`）。
    关着时 `hello.mobile` 与 `mobile.status` 只回 `{available: false, beta_settable: true}`（不露设备），其余方法回
    `TUI_BRIDGE_MOBILE_UNAVAILABLE`（`mobile.pair.cancel`、`mobile.beta_set` 除外）。
    终端版可以开关这个总闸：方法 `mobile.beta_set {enabled}`（需已登录，回同 `mobile.status`）调 `mobile::feature::apply_beta`，
    与设置页命令 `mobile_beta_set` 是同一个函数（落盘、关闸 `shut_down`、开闸按条件恢复监听、发 `mobile_devices_changed`），
    图形版各手机入口听 `mobile_devices_changed` 重拉状态，不另加事件。宿主声明了 `beta_settable` 时客户端在总闸关着也留着
    `/mobile`，面板只显示「未开启」和 Enter 开启；开着时面板末行给「关闭手机连接（Beta）」，二次确认后关。
    老宿主（没有 `beta_settable`）照旧把 `/mobile` 命令、面板、帮助条目、状态栏标记全部藏起来。没登录时也没有账号目录，同样是不可用，进对话屏后客户端重拉一次 `mobile.status`。
  - 开着时的形状：`{available: true, beta_settable: true, enabled, listening, online, devices: [{device_id, name, model, os, paired_at, last_seen_at, online}]}`
    （时间是 Unix 秒）。`mobile.pair.start` 回 `{uri, modules, expires_at, hosts, port, relay_url, short_uri, short_modules, short_min_app}`：
    `modules` 是宿主用图形版同一个二维码库编好的模块矩阵（行优先，`true` 为深色，不含静区，`crate::qr::render_modules`），终端不加依赖；
    `uri` 本身就是 v2 配对载荷。`short_uri` / `short_modules` 是同一令牌的 v3 短码（开了中转是 `m=rly`，否则 `m=lan`，docs/手机随行-B1短配对码-iOS实现.md），
    出不了时为 null；只有 App ≥ `short_min_app`（营业版本，现为 `"1.1"`）认短码，终端在 v2 画不下时改画短码、旁边提示版本要求，
    并留按键切回 v2。宿主出码时顺手打开「允许手机连接」（同图形版）。配对码实际不过期（图形版写「二维码一直有效」），
    客户端在有效期超过一天时也这么显示，否则倒计时、过期后提示按 r 重新生成。
  - 推送 `mobile_status`（形状同 `mobile.status`）：桥起监听时用 `listen_any` 挂在宿主的 `mobile_devices_changed` 上（设备增删、上下线、
    开关和 Beta 变化宿主都会发这个），有已认证连接时重算一份广播；`mobile/server.rs`、`service.rs` 不改。
  - 错误带 `message_key`（`tui:mobile.error.*`），码照搬宿主（`MOBILE_LISTEN_FAILED` 等），Beta 关着换成 `TUI_BRIDGE_MOBILE_UNAVAILABLE`。
  - 客户端：`/mobile`（中文别名 `/手机`，存在语言包里）开全屏面板：开关、添加手机、已配对设备（名称、型号、在线 / 最近在线），
    `D` / `Delete` / Enter 选中设备后二次确认（Enter / Y 才移除，其他键取消）。配对视图左边半块字符二维码（一格上下两个模块，
    四周 4 模块静区，每格都写黑白前景和底色，不跟终端底色走），符号集不是 full、没有颜色或窗口太小时退成配对链接加
    `主机:端口` 地址。配对完成（`mobile_status` 里多出设备）自动收起二维码。状态栏有手机在线时显示「手机 N」。
    文案复用图形版 `kb:channel.mobile.*`，其余在 `tui.json` 的 `mobile` 组。
  - 配对确认：桥同样用 `listen_any` 挂在宿主的 `mobile_pair_request` / `mobile_pair_resolved`（§2.31）上，转成同名桥事件，
    只发给已认证连接；Beta 关着不转（`tui_bridge::mobile::pair_event`）。字段走白名单：请求 `{request_id, name, model, os,
    address, via, expires_at}`（`via` 为 `lan` / `relay`，`expires_at` 是 Unix 毫秒，宿主按 60 秒等），了结 `{request_id, outcome,
    device_id}`。方法 `mobile.pair.decide {request_id, allow}` 回 `{resolved}`，调 `mobile_pair_decide` 拆出的
    `mobile::commands::decide_pairing`（图形版命令也改调它）：从挂起表里取走请求再送决定，图形版和终端谁先回谁生效，
    后回的、已超时的得 `false`。
  - 客户端确认卡（`tui/src/mobile/prompt.rs`、`ui/overlays/mobile_prompt.rs`）停靠在输入框上方、盖在任何浮层之上，按键最先交给它：
    设备名、型号 / 系统、地址与来源（局域网 / 经中转），右上角按 `expires_at` 倒计时。默认选中「拒绝」，Enter 只确认选中项，
    允许要按 Y 或先用方向键选到「允许」；卡片弹出后键盘要先安静 0.8 秒才认键（正在打字的「y」不算）。决定只送一次（送出时卡片
    就收起，随后的 `mobile_pair_resolved` 不再提示）；卡片还开着时收到了结：超时提示「已按拒绝处理」，其余提示「已在另一处处理」；
    本地到点也按超时收卡。能力位变成不可用时卡片一起收起。
- **宿主能力**（方案 C 能力线；宿主 `tui_bridge/runtime_caps.rs`，常量在 `tui_bridge/protocol_caps.rs`，能力本身在
  `host/capabilities.rs::HostCapabilities`；这几项不在 `protocol.rs` 的 `methods` / `events` / `codes` 里，所以不进
  docs/桥协议.md 的生成表，只在这里登记。不改 `PROTOCOL_VERSION`，老客户端不认这些字段照旧能用）：
  - `hello.host.runtime_caps`：**每次都带全部四个字段** `{screen_capture, agent_browser, desktop_notify, browser_user_session}`，
    值是 `available` / `no_display` / `no_permission` / `unsupported` / `no_session`。`hello` 时宿主现探一次
    （`host::capabilities::current_async`）。只有老宿主才会缺这一项，客户端那时按全部可用；认不出的值按不可用。
    - `screen_capture`：Windows 看交互会话（`SESSIONNAME`，SSH / 服务会话为 `no_display`）和显示器个数（0 块也是
      `no_display`）；macOS 在 SSH 下为 `no_display`，否则数显示器，暂不探屏幕录制权限；Linux 试连 `WAYLAND_DISPLAY` /
      `DISPLAY` 指的显示服务器（`host/capabilities_linux.rs`），连不上为 `no_display`，连得上时本版还没有 Linux 截屏实现，为 `unsupported`。
    - `agent_browser` / `browser_user_session`：图形版宿主（`cfg(feature = "gui")`）为 `available`，纯终端宿主
      `stabledge-host` 为 `unsupported`（没有 WebView）。
    - `desktop_notify`：只登记，当前没有工具依赖它。
  - `hello.host.capabilities` 追加两个静态串（已有的不重复加）：`screen.capture`（宿主会在 `runtime_caps.screen_capture`
    报现在能不能截、并在变化时推下面的事件；只表示「会报」，能不能截只看 `runtime_caps`）、`question.unsupported_marker`
    （回答 Agent 提问卡时认 `frontend_unsupported` 标记，见下）。
  - 推送 `host_capabilities_changed`（广播，发给所有已认证连接）：`data` 同 `hello.host.runtime_caps`。起桥后每 5 秒
    （`runtime_caps::POLL`）探一次，和上次不同才推；第一次探只记下不推；没有已认证连接时不探（刚连上的从 `hello` 拿快照，
    最多多推一次相同的值）。
  - `frontend_unsupported` 标记：前端处理不了某张 Agent 提问卡时，`turn.answer` 的答案里该题 `selected` 带
    `"frontend_unsupported"`（sidecar 常量 `python/app/tools/ack_unsupported.py::FRONTEND_UNSUPPORTED`）。sidecar 不把它当用户拒绝，
    给模型的结果是 `{status:"frontend_unsupported", message, questions}`，`message` 让模型提示用户到图形版处理；只有自由文本、
    不带标记的答案照旧。终端客户端何时发这个标记归 t1b。目前只有 `ask_user` 认这个标记，其余经 `dispatch_and_wait` 的卡
    （录入密钥、浏览器登录态选择、插件启用、分享、issue 卡）还不认。
  - sidecar 侧：同一份能力经 `SendMessageRequest.host_capabilities`（宿主在 `stream_turn` 填，前端传不进来）→
    sidecar 请求体 `host_capabilities` 下发，在周期起点冻结进 `mode_profile`，宿主做不到的工具（`take_screenshot` 看
    `screen_capture`，`browser` 看 `agent_browser`）和浏览器动作（`login` 系列、`target="user"` 看 `browser_user_session`）
    在绑定工具时就隐藏；周期中途变成不可用时执行层回 `HOST_CAPABILITY_UNAVAILABLE`（docs/error-codes.md §69）。
- **系统通知与终端提醒**（宿主 `src-tauri/src/notify/`，桥 `tui_bridge/notify.rs`、常量 `tui_bridge/protocol_notify.rs`；终端侧
  响铃 / 横幅规则见公开文档「系统通知与终端提醒」）：
  - 只在纯终端宿主 `stabledge-host` 里起（`notify::spawn_headless`，`host::headless::wire` 调；图形版的系统通知仍由前端经
    `desktop_notify` 发，行为不变）。触发订宿主提醒事件 `host::attention`：待审批 / 提问 → 待处理（`action_required`，标题
    `kb:channel.mobile.notify.approval` / `.question`，与手机离线推送同一套键；tag 即去重键，由事件源给）；一轮结束 → 纯信息
    （标题取事件源给的提示键，没有为「已回复」）；一轮失败 → 纯信息 `kb:channel.mobile.notify.failed`。正文是对话标题（`params.thread_title`），
    没有标题时正文是 `kb:channel.mobile.notify.untitled`（`body_key` 即它）。文字按宿主界面语言渲染（`notify::text`，复用终端客户端
    crate 的 `i18n`），`title_key` / `body_key` / `params` 一并给出，客户端可按自己的语言重渲染。一轮结束（完成或失败）时先撤回这条流还挂着的待审批 / 提问通知。去重与图形版同一张表（`notify::dedupe`，
    同一去重键 120 秒内只弹一次）。
  - 出口按序：系统通知（Windows：终端版自己的 AUMID `<应用标识>.terminal`，HKCU `Software\Classes\AppUserModelId` 登记显示名与图标，
    写不进退用开始菜单 `<产品名> Terminal.lnk`，主进程里发 WinRT toast，点了不做事；Linux：会话总线 `org.freedesktop.Notifications`，
    `desktop-entry=stabledge-terminal`，同 tag 用 `replaces_id` 换掉旧的；macOS 不弹）→ 终端桥 → 手机推送（接口位，现由
    `mobile::push_watch` 自己发）。没有桌面会话（`host::capabilities` 的 `desktop_notify` 不是 `available`）时系统通知这步跳过、
    只记一次 `NOTIFY_NO_SESSION`（error-codes §75）。
  - 宿主事件 **`host_notify`**（`notify::HOST_NOTIFY`，`EmitTarget::Bridge`：只给宿主内订阅方，不进任何 webview）：负载
    `{op, tag, ...}`，`op` 为 `show`（另带 `title, body, title_key, body_key, params, category, os_delivered`）或 `retract`。
    桥（`tui_bridge/notify.rs`）去掉 `op` 后转成桥事件 **`notify`** / **`notify_retract`**，广播给已认证连接；落后丢了不补
    （提醒是一次性的）。`hello.host.capabilities` 只在纯终端宿主里列 `notify.terminal`。
  - 卸载：NSIS `StablEdgeRemoveTerminalNotifyAumid`（POSTUNINSTALL，非升级）删 HKCU AUMID 键和那个快捷方式；便携 / 手动时
    `stabledge-host --unregister` 做同样的事。
- **通知中心（契约 R6）**（`tui_bridge/notifications.rs`）：方法 `notifications.list` / `notifications.mark {ids, op}` /
  `notifications.read_all {before_revision}`，全是包装：调 `sync/commands.rs` 里从图形版命令拆出的 `notifications_snapshot` /
  `mark_core` / `read_all_core`（图形版 `notifications_list` / `_mark` / `_read_all` 改为调同一批函数）。写操作在桥里签当前账号的
  scope 令牌再 `require_current_scope`（操作名 `tui_notifications_mark` / `tui_notifications_read_all`；要走网络，不持
  `account_write_guard`）。`op` 只认 `read` / `dismiss`，其它回 `TUI_BRIDGE_BAD_REQUEST`。推送 **`notifications_changed`**
  `{revision, unread_count, pending_action_count}`：桥订宿主 `sync_domain_updated`，`domain == "notifications"` 时（及订阅落后时）
  按当前快照广播。两种宿主都列能力 `notifications.center`。
  - 手机三项设置的终端侧（宿主接口见 `tui_bridge/protocol_mobile.rs`；客户端 `tui/src/mobile/settings.rs`、`mobile/safety_key.rs`、
    `app/mobile_settings.rs`、`ui/overlays/mobile_settings_view.rs`、`ui/overlays/mobile_safety_prompt.rs`）：三项各看
    `hello.host.capabilities` 里有没有明确列出 `mobile.relay` / `mobile.device_safety` / `mobile.safety_key`，没列就整项不出现。
    中转：面板顶上一行「手机中转 开 · 已连上」（`mobile.status.relay {enabled, state, code?}`，总闸开着宿主才带），R 切换走
    `mobile.relay.set {enabled}`（回同 `mobile.status`），从开到关先二次确认（Enter / Y 才关）；`/settings` 末尾「宿主现在」一组多一行只读的中转状态。
    安全档：每台手机下面一行（`safety_allowed`、`safety_key_registered`），光标在设备行上按 S 走 `mobile.devices.safety_set {device_id, allowed}`，
    关之前同样确认（宿主关的时候作废这台手机登记的安全公钥）。安全公钥确认卡：`mobile_safety_key_request {request_id, device_id,
    device_name, model, fingerprint, expires_at}` 排队，一次只停靠一张（排在配对卡之后），卡上是设备名、型号、完整指纹（折行不截断）、
    倒计时和排队张数；键盘同样先安静 0.8 秒，只认 Y（同意）和 N / Esc（拒绝），决定走 `mobile.safety_key.decide {request_id, allow}`。
    收到 `mobile_safety_key_resolved`（accepted / rejected / timeout）、本地到点、decide 回 `resolved: false` 都收卡并在对话记录里写一行结果；
    结果行只带设备名，指纹不进对话记录也不进日志。
- **能力管理面**（方案 C t1c；宿主 `tui_bridge/manage/`，客户端 `tui/src/manage/`、`ui/overlays/manage_panel.rs`、`mcp_form.rs`）：
  - 能力位（`hello.host.capabilities`）：`manage.list`、`skill.manage`、`mcp.manage`、`mcp.config`、`cli.manage`、`cli.login.setup`，
    客户端常量在 `tui/src/protocol/host_info.rs`，两边各一条单测钉住字面值。协议版本不变，老宿主没有这些能力位时
    `/manage` 与 Ctrl+E 不出现（直接敲 `/manage` 提示宿主太旧）。
  - 全是包装：技能启停调 `commands/skills/toggle_core.rs`（图形版 `skill_db_toggle` 的主体，两边共用），写库后把停用名单整批
    推给 sidecar；MCP 调 `crate::mcp::McpService`，CLI 调 `crate::cli::service`，与图形版对应页面的命令同一批函数。写操作签当前
    账号的 scope 令牌再取 `account_write_guard`（操作名 `tui_mcp_*` / `tui_cli_*`）；`mcp.test` 要连服务器，只核对作用域、不持锁。
  - 项视图的 `actions` 由宿主按状态算（`manage/views.rs`），客户端只显示有的动作；`state_key` 复用 `capabilities.list` 的不可用
    原因键。插件项只读（动作归连接中心一支）。`mcp.trust` 必须带 `mcp.get` 给出的 `fingerprint`；`mcp.upsert` 只改表单给了的字段，
    环境变量、请求头等表单里没有的设置照旧；密钥值只进钥匙串，不进日志、不回客户端。`cli.detail` 现场跑一次版本探测
    （`cli::detect::run_probe`，隐藏窗口、有超时），结果不落盘。
  - D3 初始化登录：`cli.login.start` 带 `step: "setup"` 时回目录里初始化步骤的 `run_yourself`（宿主不跑），客户端显示
    命令和说明，用户回车后再不带 `step` 发起登录；没有初始化步骤回 `TUI_BRIDGE_CLI_SETUP_UNAVAILABLE`。
  - 客户端：`/manage`（或 Ctrl+E）开全屏面板，页签技能 / MCP / CLI / 插件；`/manage plugins` 与插件页签里的 Enter、
    `/manage install <路径>` 转给连接中心一支的插件界面。删除等破坏性操作二次确认后才带 `confirm: true`。文案在 `tui.json` 的
    `manage` 组。
- **对话管理（方案 C N2，`tui_bridge/threads_manage.rs`）**：方法 `threads.rename` / `threads.delete` / `threads.export` / `threads.fork`，能力串同名，
  宿主明确列在 `hello.host.capabilities` 里才有（客户端用 `HostInfo::has_listed`，不报清单的老宿主一律没有）。**不加新推送**：
  改名、删除走图形版、手机随行同一份主体（`commands/storage/thread_manage.rs`），写库点照旧发 `threads_changed`，`kinds` 分别为 `title`、`deleted`，
  终端只收这一次。图形版侧栏的刷新：改名由共用的 `thread_manage::rename` 发一次 `channel_thread_changed {thread_id, busy, retitled: true}`
  （`busy` 是真实运行状态；带 `retitled` 的这条桥转发时跳过，终端不会再收一遍；纯终端宿主里没有窗口，等于空操作，手机改名同此），
  删除后桥另发 `channel_thread_changed`（`busy: false`）。导出只读库、写一个新文件，不发推送。分叉的写库主体
  （图形版 `thread_fork` 命令同一份）发 `thread_forked`（§2.21），桥转成 `threads_changed {kinds: ["created"]}`，桥自己不再发。
  - 删除两步：不带 `confirm: true` 时宿主什么都不做，回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（`docs/error-codes.md` §80），错误对象带
    `thread: {id, title, msg_count, updated_at, busy}`；客户端弹确认卡（Y / Enter 确认，N / Esc 取消），确认后带 `confirm: true` 再调。
    在跑的对话先停掉它的流（同图形版删前先停流，停流在宿主共用的 `thread_manage::delete` 里，手机随行删除同一条路径），最多等约 3 秒
    流退出登记再删，回 `{deleted, id, aborted}`。
  - 删的是终端当前打开的对话：客户端在发出确认删除前先放下当前对话，应答前先到的 `threads_changed {deleted}` 不会报成「已在别处删除」；
    没删成再放回去。本连接正在当前对话上跑一轮或专注着时不删，提示先停下。
  - 导出：`{thread_id, dir?}` → `{id, path}`，格式同图形版侧栏「导出为 Markdown」（Rust 移植 `commands/storage/thread_export/`，文案在
    `tui.json` 的 `export` 组，按宿主当前界面语言）。不给 `dir` 时依次用对话所在项目目录、项目主目录、用户主目录；重名加 `-2`、`-3`。
  - 客户端：`/rename [序号|id] <新标题>`、`/delete [序号|id]`、`/export [序号|id] [目录]`（不写序号就是当前对话，中文别名在语言包），
    宿主没列能力时命令不列出，但仍认得，提示「请升级 StablEdge」。Ctrl+L 列完对话后追加一行这几条命令的用法。
  - 分叉：`{thread_id, confirm?, worktree?}`，同图形版侧栏「分叉」：从最后一个已结束的 Agent 回答分叉整条对话（在跑的那一轮不算），
    分叉点和新对话 id 由宿主定，新对话沿用原标题、文件访问范围（没设上就删掉新对话，回 `TUI_BRIDGE_FORK_REFUSED {reason: scopeInheritFailed}`）、
    桌面安全档与模型。主体在 `commands/storage/thread_fork_host.rs`，纯终端宿主的手机随行也调这一份。先判拒（`TUI_BRIDGE_FORK_REFUSED`，
    带 `reason`），再两步确认：确认码另带 `fork: {worktree_available}`，客户端弹分叉卡（Y / Enter 分叉；W 在独立工作树中分叉，
    只有项目对话有；N / Esc 取消）。成了回 `{id, parent_id, title, workspace_uuid, worktree}`，客户端切到新对话；本连接正在跑一轮
    或专注着时不切，提示用 `/use <id>` 切过去。客户端命令 `/fork [序号|id]`（中文别名「分叉」）。
- **任务同步、接单、密钥分组、对话定时**（方案 C t1e；`tui_bridge/manage/sync/`、`tui_bridge/protocol_sync.rs`，客户端
  `tui/src/sync_panels/`、`tui/src/protocol/sync.rs`、`ui/overlays/sync_panels_view.rs`）：**不新增推送事件**（`protocol_sync::events`
  为空），也不新增 `manage_changed` 一类的变更通知。写操作的应答里带最新数据，`/sync`、`/schedule`、`/secret-groups` 三块面板
  写成功后一律重拉；别处（图形版、Agent）改了的内容在下次打开面板或按 F5 时看到。客户端收到不认识的事件名照旧忽略
  （`app/oauth_tests.rs::unknown_events_are_ignored`）。能力串 `issue_sync.manage`、`intake.manage`、`secret_env.groups`、
  `schedules.manage` 经 `hello.host.capabilities` 下发（老宿主不报清单时当没有）；到期投递仍走宿主原有的投递环，不经过终端。
- **宿主投递轮与纯终端提示**（plan-c-t1a，0.4.7）：投递轮的方法、推送和错误码在 `protocol_delivery.rs`，同其他分文件进
  `scripts/gen-bridge-protocol-doc.mjs` 生成的表；后两项是手写的桥推送，不进生成表。`PROTOCOL_VERSION` 不改；旧客户端不认识的事件照常忽略。方法与字段细节见 `docs/桥协议.md` §4.22、§4.23、§5.4，错误码见
  `docs/error-codes.md` §72。
  - 投递轮（`host::delivery` + `tui_bridge/delivery.rs`，常量在 `tui_bridge/protocol_delivery.rs`）：纯终端宿主认领来信、任务、
    子代理结论、对话定时和问题回传，替没人开着的对话起一轮；`--headless` 且没有窗口登记时也开。两条推送都**广播**：
    - `delivery_turn_started {thread_id, stream_id, source, run_id?}`：`source` 取 `peer` / `issue` / `subagent` / `schedule` /
      `question`；`run_id` 只有定时轮带。
    - `delivery_turn_ended {thread_id, stream_id?, source, run_id?, error?, outcome}`：`outcome` 取 `completed` / `failed` /
      `aborted` / `refused`。`refused` 是宿主没开轮（如 `DELIVERY_CHAIN_LIMIT`，`error` 带码），这时没有 `stream_id`；
      补查触发的那一次 `source` 为 `null`。
    - 想看某一轮的流式内容用方法 `delivery.watch {stream_id}`（回 `{attached}`），之后本连接收到这一轮的 `stream` 帧；这一轮的
      `turn_end` **不**转给观看的连接，收尾以 `delivery_turn_ended` 为准。`delivery.status` 列出正在跑的投递轮。
  - `task_needs_gui {task_id, task_name, due_at, run_id, code, node_id, node_type}`（`tui_bridge/task_notice.rs`，广播）：任务中心
    定时任务到期、图里有宿主任务引擎跑不了的节点（`node_id` / `node_type` 是第一个）且没有图形版窗口时，到期点记一条 `skipped`
    run 后推这条；`due_at` 是 RFC3339，`code` 固定 `TASK_SCHEDULE_NEEDS_GUI`。每个任务在宿主
    进程里只推到一次（有连接收到才算推到，没人连着时下一次到期再推）。
  - `task_review_pending {task_id, run_id, node_id, instruction, expires_at}`（`tui_bridge/task_review.rs`，广播）：宿主任务引擎
    跑到 `human_review` 节点、登记待审项后推这条；终端用 `task.review.decide {run_id, node_id, approved}` 作答（回 `{resolved}`），
    `task.review.list` 列出在等的项。等满 24 小时（`HUMAN_REVIEW_TIMEOUT_SECS`）没人作答节点失败（`TASK_ENGINE_REVIEW_TIMEOUT`）。
    能力串 `task.review.list` / `task.review.decide` 列在 `hello.host.capabilities` 末尾。
  - `task.graph_changed {thread_id, turn_id, task_id, operation, success, params}`（`tui_bridge/turn_task_graph.rs`，广播，
    方案 C 支2a）：终端任务档（`turn.send` 的 `mode: "task"`）里 sidecar 每发一个 `task_graph_op` 帧，宿主改图模块
    `task_graph::ops::run_operation` 执行完、结果交回 sidecar 前推这条；`task_graph_op` 帧本身不再转给终端。`params` 是逐行显示用的
    参数（`node_id`、`label`、`from_*` / `to_*`、`keys`、`task_name`、`status`、`summary`，失败时 `error` / `code`，码见
    `docs/error-codes.md` §84）。终端（`tui/src/taskmode.rs`）只显示当前对话的，一次一行。草稿方法 `task.draft.list` /
    `task.draft.get` / `task.draft.save` 的能力串同名，列在 `hello.host.capabilities`；`save` 成功后经 `channel_thread_changed`
    通知图形版重读这条对话。
  - `update_policy` / `hello.update` 多一个只增可选字段 `without_package: true`（`tui_bridge/update_policy.rs`）：低于底线又没有
    终端包时出现，`force_update` 仍为 `true` 但不挡 `turn.send`，`latest_version` 为空串、`download_url` 是说明页；平时不写。
- **侧栏分组**（Q-257 4a，0.4.7；`tui_bridge/folders.rs`、`tui_bridge/folder_sync.rs`，线上常量 `tui_bridge/protocol_folders.rs`，客户端
  `tui/src/protocol/folders.rs`）：方法 `folders.list` / `folders.create` / `folders.update` / `folders.delete` / `folders.reorder` /
  `conversation.move`，能力串 `folders.manage`，桥协议 1.6.0。读写走宿主 `folders_core`，与图形版侧栏、手机随行同一份 user.db。
  - 推送 `folders_changed {workspace_id?}`（广播）：不是桥自己发的，而是把宿主事件 §2.70 经 `host_feed::forward` 转过来，同一项目
    300 毫秒内合并成一条；任何一端（图形版、手机、别的终端、本连接自己）改了都推。宿主订阅落后丢了事件时推一条不带 `workspace_id`
    的，客户端把看过的项目都重拉。没有终端连着时整条跳过；宿主没列 `folders.manage` 的老宿主不推。
  - 错误码照搬 `docs/error-codes.md` §94（不存在、读写失败、账号切换中落到桥的通用码）。客户端 `/folders`（中文别名在语言包），
    `/threads` 按分组列；客户端暂不调 `folders.reorder`。方法与字段细节见 `docs/桥协议.md`（需按 1.6.0 重新生成）。

### 7A.1 专注（`tui_bridge/focus/`）

终端版的专注由宿主里的 FocusSession runner 编排（图形版仍由前端 `src/features/focus/` 编排，两边不共用会话）。宿主盯梢、
截图（`commands::focus::snapshot_inner`，不走账号写守卫，账号取宿主当前会话）、终端片段（60 行、已脱敏）都复用图形版那一套；
攒批与闸门常量照抄 `focusAutoTurn.ts`（`SETTLE_MS=2500`、`MAX_BATCH_MS=15000`、`MIN_TURN_GAP_MS=10000`、`OWN_UI_QUIET_MS=3000`、
每小时 60 轮），终端触发规则照抄 `focusTerminals.ts` 的 `DEFAULT_TERMINAL_RULES`。

- **`hello.focus`**（`capabilities.list` 结果里的 `focus` 同内容，缓存 30 秒；`focus.capabilities` 重新探测）：
  `{terminals, screens: {available, reason?}, windows: {available, reason?}, picker_window, visual, visual_reason?, max_terminals: 16, max_targets: 8}`。
  按实测填：真截到一帧屏幕才算 `screens`，真截到一个窗口（最多试 3 个未最小化的）才算 `windows`，`picker_window` 由 picker
  模块判断；`visual = picker_window && (screens.available || windows.available)`。`reason` 取 `no_display` / `no_window` /
  `capture_failed` / `system_dialog_only`；`visual` 为假时 `visual_reason` 为 `webview_unavailable`（小窗建不出）或屏幕那一项的原因。
  只在宿主能自己列出画面时（`selection = list`：Windows、macOS、Linux X11）才实测；Linux 上只能由系统弹框选画面时
  （`selection = system_dialog`，Wayland 的 xdg-desktop-portal）两项都报 `system_dialog_only`，终端版暂不能选屏幕和窗口；
  Linux 上两种方式都用不了时两项报 `no_display` / `no_window`。
- **方法**：

| 方法 | 参数 | 结果 |
|---|---|---|
| `focus.capabilities` | — | 同 `hello.focus` |
| `focus.terminals.list` | — | `[{shell_id, label, kind, shell, owner, cwd, command, status}]`，只列 running 的；`label` 同终端标签页标题 |
| `focus.pick` | `initial?: {targets, regions}`、`client_pid?`、`console_hwnd?` | 小窗提交或关掉后才回：`{status:"ok", targets:[{key, target, label, minimized}], regions:{key: FocusRegions}}`、`{status:"cancelled"}`，10 分钟超时回 `{status:"cancelled", reason:"timeout"}` |
| `focus.start` | `thread_id, requirement?(≤8000 字), targets, client_pid?, console_hwnd?` | `FocusStatus` |
| `focus.add` | `thread_id, targets` | `FocusStatus` |
| `focus.remove` | `thread_id, watch_ids` | `FocusStatus` |
| `focus.update` | `thread_id, watch_id, regions` | `FocusStatus`（只对屏幕 / 窗口，终端回 `BAD_REQUEST`） |
| `focus.stop` | `thread_id` | `{stopped}`：没在专注时为 `false`，不算错 |
| `focus.status` | `thread_id` | `FocusStatus`；没在专注时 `active:false`、`watches:[]` |

- **目标**：`{kind:"terminal", shell_id}` 或 `{kind:"display"|"window", target:{kind:"display", index}|{kind:"window", hwnd}, label?, regions?}`。
  `kind` 与 `target.kind` 不一致、列表为空回 `BAD_REQUEST`；终端要在跑、显示器要在、窗口要在且不属于终端版自己（见「自激排除」），
  否则回 `FOCUS_TARGET_UNAVAILABLE`，整批不开。同一 `key` 只留第一个；`focus.add` 遇到已在盯的同 `key` 跳过，已丢失的同 `key`
  原地重开（沿用原 `watch_id`）。`label` 没给时宿主起名（「显示器 N」、「应用名 · 窗口标题」）。
- **上限**（`FOCUS_LIMIT`，`message` 带上限数字）：终端 16（sidecar `FOCUS_TERMINALS_MAX`）、屏幕与窗口合计 8（宿主自定，
  `tui_bridge/focus/limits.rs`）、工作要求 8000 字（`FOCUS_SYSTEM_PROMPT_MAX_CHARS`）、每个目标用户蒙版 16 块。丢失的目标不占名额。
- **`FocusStatus`**：`{thread_id, active, started_at_ms, requirement, watches:[{watch_id, key, kind, label, state, lost, regions_set, target?, regions?}], turns_this_hour, rate_limited_until_ms}`。
  `watch_id` 是 `w1`、`w2`… 这样的会话内编号（不是宿主盯梢 id）；`state` 为 `watching` / `lost`，`lost` 为 `frame_lost` /
  `app_lost` / `terminal_closed` / `capture_failed`（规则照 `focusTargets.ts::resolveTarget`：窗口关了先在同进程里按句柄、再按
  标题找回，找回就换到新窗口接着盯，`key` 随之变成新句柄）；`target` / `regions` 只有屏幕和窗口带，给 `/focus edit` 当
  `focus.pick` 的 `initial`。丢失的目标留在列表里，其他目标照常盯。
- **推送**：
  - `focus_status`（广播）：载荷 `FocusStatus`，开始、增删、改屏蔽、丢失、限速开始与解除、每轮结束都推。
  - `focus_turn_started`（只推给发起专注的连接）：`{thread_id, turn_id, images:[这轮截了图的目标名], terminals:[shell_id]}`；
    `turn_id` 就是这一轮的 `stream_id`，之后照常推 `stream` / `turn_end`。
  - `focus_stopped`（广播）：`{thread_id, reason}`，`reason` 为 `requested`（`focus.stop`）或 `disconnected`。
- **自动轮次**：正文照图形版拼（`chat:focus.auto.changed` 一段 + 每个命中的终端一段 `chat:focus.auto.terminal` 加最近 60 行围栏代码块，
  按宿主界面语言渲染），带上本轮截图（`image_attachments`）与 focus head（`chat_mode=agent`，`focus{system_prompt=工作要求,
  terminals=还在盯的终端（只读）, remote=false}`，签名 `agent:focus`）。走与 `turn.send` 同一条路（落库、改动、审批照常），
  轮次记在发起专注的连接名下。强制更新生效时这一批丢弃。截图期间对话被占了就放回去等下一次。
- **专注中手动发的 `turn.send`**（`tui_bridge/turn_mode.rs`）：顺序是先查登录（没登录最先回 `NOT_READY`），再看这条对话在不在
  runner 登记表里。正在专注时**跳过模式校验**：不看 `mode` 和附带参数（`plan_context` / `harness_*` / `display_text` / `todos`
  都忽略，落库气泡就是 `text`），也不走「专注对话没带 `mode` 就拒」，宿主带上同样的 focus head，应答 `mode` 为 `focus`。
  没在专注时照上「会话模式」原样走（专注签名的对话不带 `mode` 回 `MODE_UNSUPPORTED`）。客户端 `App::mode_param`
  对专注对话不带 `mode`，正好交给宿主判定；应答的 `focus` 客户端 `Mode::from_wire` 认不出，按当前模式记这一轮。
  专注中不能切模式（客户端文案 `chat:mode.focus.locked`）。
- **自激排除**（`tui_bridge/focus/self_pids.rs`）：只排除终端版自己所在的那扇顶层窗口，分两种——
  - 按窗口：`console_hwnd` 与它所有者链的根窗口（`GetAncestor(GA_ROOTOWNER)`；伪控制台里控制台窗口是看不见的伪窗口，
    根窗口才是用户看到的终端主窗；conhost 里就是它自己）。
  - 按进程：`client_pid` 沿父进程链上溯（最多 32 层，走到 `explorer.exe` 就停、不收它），加上控制台窗口所属进程，
    **减去根窗口所属的进程**——多窗口的终端宿主（所有窗口同在一个进程里）只排除终端版所在的那一扇，其他窗口照常可盯。
  - 取不到 `console_hwnd` 或它的根窗口（及所属进程）时退回按进程排除，根窗口的进程也收进来（宁可多排除）。规则通用，
    不按终端产品特判；宿主没把伪窗口挂到自己窗口下时，根窗口就是伪窗口本身，宿主进程只能经父链按进程排除。

  句柄命中或所属进程命中的窗口不出现在 `focus.pick` 的候选里（`exclude_pids` / `exclude_hwnds`）、`focus.start` /
  `focus.add` 指定了回 `FOCUS_TARGET_UNAVAILABLE`、窗口丢失后找回时不算候选；盯显示器时变化判定与截图每帧现取
  这些窗口（含以排除句柄为所有者链根的弹窗）的位置、当作额外蒙版遮掉（只占用户蒙版剩下的名额）。
  两个参数都可省略（只是少排除），非 Windows 平台不排除（也没有窗口枚举）。
- **与图形版互斥**：图形版有任何盯梢在跑时 `focus.start` 回 `FOCUS_ACTIVE`；runner 有会话时图形版的 `focus_watch_start` /
  `focus_terminal_watch_start` 回 `FOCUS_TUI_ACTIVE`。同一条对话已在专注也回 `FOCUS_ACTIVE`。
- **错误码**：`FOCUS_ACTIVE`、`FOCUS_LIMIT`、`FOCUS_TARGET_UNAVAILABLE`、`FOCUS_PICKER_UNAVAILABLE`、`FOCUS_PICK_BUSY`、
  `FOCUS_NOT_ACTIVE`（`add` / `remove` / `update` 时没在专注），都带 `message_key`（`tui:focus.error.*`）；`watch_id` 不存在回 `NOT_FOUND`。

### 7A.2 诊断与只读设置（`tui_bridge/settings.rs`）

终端里改不了的设置只给看，改动仍去图形版。不改 `PROTOCOL_VERSION`，靠 `hello.host.capabilities` 里的同名能力串协商
（`diag.last_exit` / `diag.log_bundle` / `settings.safety`，常量 `tui_bridge/protocol_settings.rs::capabilities::STATIC`）；
客户端没看到能力串时只说一句「请升级」，老宿主回 `TUI_BRIDGE_UNKNOWN_METHOD` 也按不支持处理。`host.shutdown` 能力串只在
真正实现了它的纯终端宿主上声明（`host_shutdown::capability()`），不拿它判断宿主种类；告别语按 `hello.headless`。

- **`diag.last_exit`** `{}` → `{previous: {kind, reason, at, version} | null, abnormal, incidents: [{reason, at}], credential_store, system_store}`：
  与图形版崩溃记录同一份（`crash::last_exit_status`），不带调用栈、panic 位置、线程名与附加说明。
- **`diag.log_bundle`** `{dir?}` → `LogBundleResult {path, files, total_bytes, truncated}`：与图形版「打包日志」同一份核心
  （`diag::export_core`，白名单 + 脱敏，不联网）。`dir` 必须是已存在的绝对路径，否则 `TUI_BRIDGE_DIAG_DIR_INVALID`；省略时写到宿主日志目录下的
  `bundles`。写不出来回 `DIAG_BUNDLE_WRITE_FAILED`（系统错误可能含路径，只进日志）。客户端等 90 秒。
- **`settings.safety`** `{thread_id?}` → `{confirmation_enabled, approval_timeout_seconds, untimed_card_categories,
  access_scope: {global, effective, source: global|thread|unavailable}, terminal_logs_readable, cli_unattended_profile, credential_store, system_store}`：
  前三项只读 GET sidecar 通用设置（不进缓存），sidecar 没就绪时为 `null`；访问范围与图形版同一套生效规则，对话覆盖读不出来时按受限。
  `cli_unattended_profile`（Q-318 S1，`read-only` / `workspace-write` / `full`，缺省只读）是 `se exec` / `se acp`（旧名 `stabledge`）
  无人值守轮最多到哪一档；存储里不认识的词按只读读。终端里用 `settings.safety.set` 改，往宽改要 `confirm`。
  宿主状态还没装好回 `TUI_BRIDGE_SETTINGS_UNAVAILABLE`。客户端在 `/status` 末尾画成只读几行。
- **凭据库状态**（两个方法都带，只读）：`credential_store` 与登录态里同形（见上「凭据存放处」，不带没存下的原因）；`system_store`
  为 `available` / `unavailable` / `unknown`——复用启动时定下的存放处，不另做探测、不按平台分支：改存文件即 `unavailable`，
  用系统凭据库即 `available`。`unknown` 留给以后接入运行期探测时用，这一版宿主不发；客户端遇到 `unknown` 或不认识的值都不说。
  客户端 `/diag`、`/settings` 在不可用时各说一句（不点名是哪种凭据库）。
- **离线打包**：`stabledge-tui --log-bundle [目录]`（目录默认当前目录）先照常连桥，连上就发 `diag.log_bundle`（一次性请求）；没有宿主在跑时调
  同目录的 `stabledge-host --log-bundle <目录>`：在 `host::headless::run` 最前面处理，只读日志与崩溃目录，不拿宿主锁、不开会话标记、
  不起 sidecar、不连桥、不初始化宿主日志，写完就退出；成功把结果 JSON 打到标准输出（退出码 0），失败只把错误码打到标准错误（退出码 1）。
  找不到纯终端宿主时不去拉图形版。
- **推送**：客户端消费 `host_capabilities_changed`（宿主运行期能力变化），更新 `hello.host.runtime_caps` 的那份缓存，`/settings`、`/status`
  末尾的「宿主现在」一行据此显示。

### 7A.3 git 与子代理分支（方案 C 支10a，`tui_bridge/git/`、`tui_bridge/subagent_branches.rs`）

纯终端下用图形版同一套 git 写链和子代理分支卡片的主体。方法、字段与错误码见 `docs/桥协议.md`（由 `protocol_git.rs` /
`protocol_subagent.rs` 生成）与 `docs/error-codes.md` §92.1；客户端面板 `tui/src/git_panel/`（`/git`、`/branches`）。
不改 `PROTOCOL_VERSION`，靠 `hello.host.capabilities` 里的能力串协商：`git.write`、`git.merge`、`git.worktree`、
`subagent.branches`、`subagent.report_save`（两种宿主都列）；客户端没看到 `git.write` / `subagent.branches` 就不列对应命令。
没有 git 进度事件，桥上也不转发进度。

两条桥推送（广播，`broadcast::has_subscribers()` 为假时不发），都是宿主事件原样转来，载荷不改：

- **`git.repo_changed`** `{root, reason}`：宿主 `git_repo_changed`（§2.22）转来，起桥时由 `tui_bridge/git/mod.rs::spawn_forwarder`
  经 `host_feed::forward` 挂一次。任何来源的 git 写操作结束（成功、失败、冲突都发）。`reason` 同 §2.22 的取值，只作提示。
  客户端开着 `/git` 且 `root` 与面板看的根相同（不分大小写、斜杠方向、末尾斜杠）时重拉 `git.status` 和当前页签的数据。
- **`subagent.branches_changed`** `{thread_id}`：宿主 `sandbox_branches_changed`（§2.25）转来（`tui_bridge/subagent_branches.rs::spawn_forwarder`）。
  客户端开着这条对话的 `/branches` 时重拉 `subagent.branch.list`。

不认识这两条的旧客户端照常忽略。占用确认不靠推送：`GIT_OPS_WORKSPACE_ACTIVE` 的错误对象直接带 `units`。
### 7A.4 办公室与团队（`tui_bridge/team/`，支3）

不改 `PROTOCOL_VERSION`，靠能力串协商：`mode.team`（`turn.send` 接受团队模式、办公室对话可写、`team.offices.*` / `team.office.get` /
`team.lead_message`）与 `team.manage`（团队、角色、角色记忆 / 经验 / 资料、任务卡片的查看与管理），常量 `tui_bridge/protocol_team.rs::CAPABILITIES`。
方法表与错误码表由 `scripts/gen-bridge-protocol-doc.mjs` 生成到 `docs/桥协议.md`，这里只记事件与帧。

- **`team_changed`** `{kind, id?}`：`team.*` 写方法成功后经桥广播给所有终端连接（取值同 §2.68），图形版同时收宿主事件。客户端在办公室里收到
  `office` / `team` 时重调 `team.office.get` 刷新成员名单；当前办公室已被删（回 `TUI_BRIDGE_TEAM_NOT_OFFICE`）时退出办公室并提示。
- **办公室轮次的帧**：负责人的团队工具（`team_member` / `team_wait` / `team_task`）照常是工具帧；成员是 `worker_spawned` /
  `worker_done` 帧，`instance_id` 以 `team:` 开头。无界面轮次收尾时把成员与子代理落成 `worker_group` 段（`headless_workers.rs`），
  `threads.messages` 的精简段带 `worker_group`（`metadata.workerGroup`）与 `agent_name`，客户端回放历史时把它还原成上述两种帧。
- **认出办公室**：`threads.messages` 应答多带 `office: bool`（只增不改，`team.db` 里有这条对话的团队绑定为 `true`；读不了团队库按 `false`；
  旧宿主不带，客户端按 `false`）。办公室是隐藏 thread，不进 `threads.list`；客户端从任何路径打开对话（`/use <id>`、`--thread`、
  同步重拉）看到 `office: true` 就调 `team.office.get`，按进办公室的方式装好成员名单、团队模式与中途发言路由。
- **删除**一律两步：不带 `confirm: true` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`（办公室带 `office`，其余带 `target: {kind, id, name}`），
  客户端弹确认卡后带 `confirm: true` 重调。

## 8. 当前代码对照

- 事件名常量真相源：
  - Rust（单一真相源）：`src-tauri/src/ipc/constants.rs`（`events` + `ui_events` 模块）
  - 前端生成产物：`src/generated/ipc_constants.ts`（由 `codegen_ipc_constants` 从 Rust 生成）
  - 前端装配层：`src/platform/events.ts`（从生成产物导入，补充文档注释与 payload map）
  - Python 生成产物：`python/app/ipc/generated_constants.py`（由 `codegen_ipc_constants` 从 Rust 生成）
  - Python 兼容入口：`python/app/ipc/constants.py`（从生成产物 re-export）
- 事件 payload 类型真相源：
  - `SidecarReadyPayload` / `SidecarFailedPayload`：`src-tauri/src/ipc/payloads.rs` → specta → `src/generated/commands.ts`
  - `SidecarLifecycle`（快照 tagged union）：`src-tauri/src/state/sidecar_lifecycle.rs` → specta → `src/generated/commands.ts`
  - `AgentStreamEvent`：**受控例外**，手写在 `src/platform/events.ts`（SSE 透传宽 payload）
  - 前端 `src/platform/events.ts` 中上述稳定 payload 均为 re-export / type alias，不再是第二真相源
- 状态快照命令（冷启动补读）：
  - 宿主：`src-tauri/src/commands/sidecar.rs`（`sidecar_lifecycle_state`）
  - 宿主状态机：`src-tauri/src/state/sidecar_lifecycle.rs`（`SidecarLifecycle`）
  - 前端命令常量：`src/platform/commands.ts`（`CMD.SIDECAR_LIFECYCLE_STATE`）
- 宿主事件发送点：
  - `src-tauri/src/commands/agent.rs`（`agent_stream`）
  - `src-tauri/src/commands/agent/stream_release.rs`（`agent_thread_idle`，使用 `ThreadIdlePayload`；僵尸槽回收 `stream_reclaim.rs` 经同一个 `release_and_announce` 发）
  - `src-tauri/src/state/lifecycle.rs`（`sidecar_ready` / `sidecar_failed` / `sidecar_restarting`，使用 `SidecarReadyPayload` / `SidecarFailedPayload` / `SidecarRestartingPayload`）
  - `src-tauri/src/commands/browser_tab.rs`（`browser_tab_navigated` / `browser_tab_open_requested` / `browser_tab_downloaded` / `browser_tab_title_changed` / `browser_tab_login_form_detected`，使用 `BrowserTabNavigatedPayload` / `BrowserTabOpenRequestedPayload` / `BrowserTabDownloadedPayload` / `BrowserTabTitleChangedPayload` / `BrowserTabLoginFormDetectedPayload`；后者的伪 scheme 消费逻辑实现在 `src-tauri/src/commands/browser_login_detect.rs`）
  - `src-tauri/src/agent_browser/service.rs`（`browser_tool_open_requested` / `browser_tool_close_requested`，使用 `BrowserToolOpenRequestedPayload` / `BrowserToolCloseRequestedPayload`；经薄转发路由 `routes/browser_tool.rs` 调用）
  - `src-tauri/src/channel/delivery_notice.rs`（`channel_delivery_notice`，使用 `DeliveryNotice`）
  - `src-tauri/src/fs_watch/mod.rs`（`fs_watch_changed`，`emit_to` 登记窗口，使用 `FsWatchChangedPayload`）
  - `src-tauri/src/agent_browser/user_tab/events.rs`（`browser_tab_agent_acting_started` / `_step` / `_ended`，`emit_to` 主窗口，见 §2.51）
  - `src-tauri/src/credentials/invalidated_event.rs`（`auth_session_invalidated`，使用 `AuthSessionInvalidatedPayload`，见 §2.52）
  - `src-tauri/src/credentials/password_change_event.rs`（`auth_password_change_required` / `auth_password_change_cleared`，使用 `AuthPasswordChangePayload`，见 §2.55；emit 调用点：broker `install_session` / `password_gate.rs`（refresh 翻转、`mark_password_change_required`），经 `credentials/password_change_report.rs` 与 `sync/push/password_gate.rs` 上报）
- 前端内部事件发送/监听点：
  - `src/api/auth/AuthManager.ts`
  - `src/components/Skills/SkillStore.tsx`
  - `src/stores/chatStore.ts`
  - `src/components/Chat/ChatView.tsx`
  - `src/app/shell/AppShell.tsx`（sidecar 观测、auth_logout 等监听）
- 门禁命令：
  - `npm run check:codegen:commands`：command type 生成 regen-diff
  - `npm run check:codegen:ipc`：IPC 常量生成 regen-diff
  - `npm run check:all`：聚合所有 codegen + typecheck

如本文与代码冲突，以代码为准，并应在修改代码的同一变更中同步修正文档。
```
