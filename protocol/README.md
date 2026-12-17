# StablEdge 应用协议

本目录承载 UI、Rust Host、Agent Sidecar 与受控扩展进程之间复用的 versioned wire
contract。插件 Manifest、Workspace、Worker 与 Service 协议仍只位于
`plugin/protocol/`，两者不得混用。

## 真相源选择

- Tauri command 请求/响应：Rust serde + tauri-specta。
- Host 事件名与 IPC 常量：`src-tauri/src/ipc/constants.rs`。
- Agent Sidecar HTTP：FastAPI Pydantic + OpenAPI。
- 三个及以上运行时共同消费的领域对象：本目录的 JSON Schema。

同一 wire type 只能选择一种真相源。若对象只存在于 Tauri command 或 FastAPI HTTP，
不得为了“统一”再在本目录复制一份 schema。

## 版本规则

1. 每个领域目录使用 `<domain>-v<major>/`。
2. 向后兼容的可选字段可以在同一 major 内增加。
3. 删除字段、改变字段含义、收窄 enum 或改变必填性必须建立新 major。
4. 每个 payload 必须携带 `schema_version`；加载方不得静默接受未知版本。
5. 未知字段默认拒绝，除非对应 schema 明确允许扩展对象。

## 生成

```text
npm run codegen:app-protocol
npm run check:codegen:app-protocol
```

`protocol/registry.json` 是 codegen 输入清单。生成物禁止手工修改：

- TypeScript：`src/generated/`（`outputs.typescript` 可选，前端有消费方时才登记）
- Rust：`src-tauri/src/<domain>/generated_contract.rs`
- Python：`python/app/<domain>/generated_contract.py`

新增协议时必须同时提供 JSON Schema、各消费端测试和 codegen drift gate。禁止一次创建
没有实现消费方的全量占位协议。

## 已登记协议

- `prompt-v1`：四条 Prompt 管线的桌面可编辑 override；
- `studio-v1`：仅当前应用会话有效的 Plugin Studio 项目根 grant；
- `recall-v1`：当前项目可见 user / assistant_final 检索命中，以及结构化 MemoryEntry；
- `governance-v1`：Backend 签发、Host 单点验签的能力快照；
- `node-v1`：Task / Flow 共用的 Host-owned `NodeSpec` 草案；
- `channel-v1`：Connector 入站事件、Host 出站 delivery、provider ACK 与生命周期状态；
- `agent-v1`：主对话 agent 流的帧契约，目前只有轮中送达 `midround_delivery_applied` 帧、它的段标记
  `MidRoundDeliveryMarker` 与收尾补写清单 `MidRoundDeliveryLedger`（登记见 `docs/events.md` §2.1.1）；
- `skill-script-v1`：本地 Skill `run_script` 经 Security Gateway 的时间预算（Q-94）。契约是两个 `x-constants`：
  脚本上限 `SKILL_SCRIPT_MAX_TIMEOUT_SECONDS` 与快照准备预算 `SKILL_SCRIPT_SNAPSHOT_PREPARE_BUDGET_SECONDS`。
  宿主（`src-tauri/src/security/skill_script/generated_contract.rs`，经 `sandbox/policy.rs` 与 `skill_script/prepare.rs`
  引用）和 Sidecar（`python/app/skills/generated_skill_script.py`，经 `app/skills/constants.py` 引用；网关超时取两者之和）
  各生成一份。`SkillScriptTimeBudget` 对象只镜像这两个数，不上线传输。
- `secret-env-v1`：密钥变量命名分组 `SecretEnvGroupSpec`（Q-84，只有名字没有值）与三端共用的上限常量
  `SECRET_ENV_GROUP_MAX`（一组成员数 = 一张录入卡的变量数，6）、`SECRET_ENV_GROUP_NAME_MAX_CHARS`、
  `SECRET_ENV_DESCRIPTION_MAX_CHARS`。
