# Rule Proposal 传输 v1 / Policy v2 契约

## 真相源

仓库现有 codegen 只覆盖 Tauri command、IPC 常量、plugin 与 app-protocol schema，
不生成 Sidecar → Security Gateway HTTP DTO。本协议因此采用显式强类型：

- Host 权威状态、错误、路由行为：`src-tauri/src/security/rule_proposal/` 与
  `security/server/routes/rule_proposal.rs`；
- Sidecar 边界校验：`python/app/tools/rule_proposal_contracts.py` 的 Pydantic models；
- UI 展示边界：`ruleProposalApprovalPayload.ts` 的窄类型守卫与
  `RuleProposalApprovalCard.tsx`；
- 跨语言 hash 唯一向量：`hash-vectors.json`。

生成目录没有本协议文件，禁止手改 `src/generated` 或 Python/Rust generated 文件冒充
codegen。协议字段变更必须同一切片更新三端类型、共享向量、本文与专项测试。

## 状态机

```text
preview -> pending
pending --apply+CAS--> applied --revert+CAS--> reverted
pending --deny------> denied
pending/applied --CAS mismatch or expiry--> stale
apply 的不可恢复存储/文件错误 -> failed（返回 RULE_PROPOSAL_APPLY_FAILED）
```

`denied`、`reverted`、`stale`、`failed` 为终态。任何终态重复 decide 返回
`RULE_PROPOSAL_ALREADY_DECIDED`。apply/revert 不自动 merge。

## 类型化 HTTP

- `POST /secure/rule-proposal/preview`
  - request：`thread_id`、`tool_call_id`、可选 `member_id`、相对 `target_path`、
    `candidate_content`
  - response：`proposal_id`、`status`、`workspace_uuid`、成员字段、`target_path`、
    `source_layer`、`scope_root`、`target_kind`、`target_backend`、`before_exists`、
    `before_hash`、`after_hash`、`proposal_revision`、`chain_revision`、
    `unified_diff`、`tracked`、`inherited_rules`、`override_impact`、
    `replaces_legacy`、`created_at_ms`、`expires_at_ms`
- `POST /secure/rule-proposal/inspect`
  - request：`proposal_id`、`thread_id`
  - response：同 preview；只用于已应用 proposal 的 revert 审批
- `POST /secure/rule-proposal/decide`
  - request：`proposal_id`、`thread_id`、`decision(apply|deny|revert)`、强类型 receipt
  - receipt：`receipt_id` 必须等于本次 UI → Host `agent_submit_tool_approval` 的
    `approval_id`，并绑定 proposal/workspace/member/target/proposal-revision/
    chain-revision/hash/thread/tool-call/decision、签发/到期时间、`policy_version=2`
  - response：返回 proposal/status/workspace/member/target/scope/backend/revision/hash

三条路由均要求运行期 Sidecar token；缺失或错误 fail closed。

## 稳定错误

- `RULE_PROPOSAL_NOT_FOUND`
- `RULE_PROPOSAL_STALE`
- `RULE_PROPOSAL_ALREADY_DECIDED`
- `RULE_PROPOSAL_SCOPE_INVALID`
- `RULE_PROPOSAL_APPLY_FAILED`
- `RULE_PROPOSAL_RECEIPT_INVALID`
- `RULE_PROPOSAL_RECEIPT_REPLAYED`
- `RULE_PROPOSAL_BYPASS_DENIED`

## 安全边界

模型只能指定已绑定 workspace member 下的相对 target；workspace、scope、backend、
hash、revision、diff 与 impact 全由 Host 解析。正式 target 仅允许根或嵌套
`AGENTS.md` / `AGENTS.override.md`，拒绝绝对路径、`.` / `..`、别名文件名、
`.git` / `.stabledge`、越界路径、symlink 与非 regular file。Composite workspace
必须显式绑定 member；Local 与 POSIX SSH backend 共用同一目标语义。

普通 `/secure/file/write`、Sidecar `text_file.create/modify` 及直接 shell/terminal
路径均拒绝正式或 legacy 项目指令文件，合法变更只能通过 proposal 审批。

审批事件沿用 `tool_permission_request`，固定 `kind=rule_proposal_approval`、
`approval_mode=once`、`approval_scope=single_call`。UI 只显示 Host diff、允许本次和
拒绝；不产生 file_edit 事件，因此不进入 Monaco Keep/Undo。

Host 在转发 `tool_name=rule_proposal` 的裁决前签发一次性 approval grant，只在 user.db
v29 专表保存 `approval_id`、`approved`、签发/到期/消费时间，不保存正文、diff 或 token。
Sidecar 不能自签 receipt ID；Gateway 在同一 `BEGIN IMMEDIATE` 中校验决定方向与期限并
原子消费 grant、receipt、proposal 状态和 audit。缺失、篡改、重放或过期均 fail closed；
Sidecar 返回 `success=false` 时 Host 撤销未消费 grant，其它工具审批语义不变。

FS/SFTP 与 SQLite 不宣称跨资源原子性。Local 使用临时文件 + rename，Remote POSIX
使用同目录临时文件 + SFTP rename；apply/revert 发布后若 SQLite 收尾失败，Host 必须
分别恢复 before（原先不存在则删除）或 after。补偿失败稳定返回
`RULE_PROPOSAL_APPLY_FAILED` 并记录失败审计，使状态保持可诊断、可恢复。

每次 apply/revert 前同时校验内容 CAS、`proposal_revision` 与当前
`chain_revision`；作用域规则链已变化时 proposal 转为 `stale`。成功后 Host 使 A1
workspace index 失效，Sidecar 通过 A2 preflight 重解当前作用域并刷新后续模型上下文。
