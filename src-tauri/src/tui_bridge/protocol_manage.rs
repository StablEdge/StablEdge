//! 能力管理与设置面板（方案 C t1c）的线上常量：方法名、推送事件、桥自己的错误码
//! （`docs/error-codes.md` §74）。经 `protocol::manage` 再导出。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。分派在 `tui_bridge/manage/`。

/// 方法名。
pub(super) mod methods {
    /// 管理面板数据（能力 `manage.list`）：`{kind?: "skill"|"plugin"|"mcp"|"cli"}`，回 `{items: [{kind, id, name, description, enabled, state, state_key?, state_text?, actions[], tags[], source?, version?, setup?}]}`。`actions` 由宿主按状态算，客户端只显示有的动作；插件项只读（动作归连接中心一支）。
    pub const MANAGE_LIST: &str = "manage.list";
    /// 技能启停（能力 `skill.manage`，写）：`{name, enabled}`，回这一项的视图。写库后把停用名单推给 sidecar。
    pub const SKILL_SET_ENABLED: &str = "skill.set_enabled";
    /// MCP 服务器详情（能力 `mcp.manage`）：`{server_id}`（id 或名字），回启动命令或地址、指纹、信任、状态、待确认工具数、密钥状态（不带值）和可编辑的 `config`。
    pub const MCP_GET: &str = "mcp.get";
    /// MCP 服务器启停（写）：`{server_id, enabled}`，回这一项的视图。停用立即关闭进程。
    pub const MCP_SET_ENABLED: &str = "mcp.set_enabled";
    /// 信任 MCP 服务器（写）：`{server_id, expected_fingerprint}`；指纹和当前不一致时回服务层原码，客户端重新 `mcp.get` 让用户再确认。
    pub const MCP_TRUST: &str = "mcp.trust";
    /// 撤销信任（写）：`{server_id}`，回这一项的视图。
    pub const MCP_REVOKE_TRUST: &str = "mcp.revoke_trust";
    /// 工具列表：`{server_id, refresh?}`，回 `{tools: [{name, title, description, enabled, state, approval_state, pending}]}`。`refresh` 为 true 时会拉起服务器。
    pub const MCP_TOOLS_LIST: &str = "mcp.tools.list";
    /// 接受新增 / 变更的工具（写）：`{server_id, tools?: [名字]}`（不给 = 全部），回 `{accepted, tools}`。
    pub const MCP_TOOLS_ACCEPT: &str = "mcp.tools.accept";
    /// 单个工具启停（写）：`{server_id, tool, enabled}`，回 `{tools}`。
    pub const MCP_TOOL_SET_ENABLED: &str = "mcp.tool.set_enabled";
    /// 重新连接（写）：`{server_id}`，回这一项的视图。
    pub const MCP_RESTART: &str = "mcp.restart";
    /// 测试连接（写）：`{server_id}`，回 `{ok, elapsed_ms, protocol_version?, tool_count, error?: {code, message}}`。
    pub const MCP_TEST: &str = "mcp.test";
    /// 诊断日志：`{server_id, tail?}`，回 `{lines: [..]}`（stderr 尾部、事件、最近调用，已脱敏）。
    pub const MCP_LOGS: &str = "mcp.logs";
    /// 新建或修改 MCP 服务器配置（能力 `mcp.config`，写）：`{server_id?, config: {name, transport, command, args, cwd, url, description}}`。改已有的只改给了的字段，环境变量、请求头和其余设置照旧；启动指纹变了服务器回到「待信任」。回同 `mcp.get`。
    pub const MCP_UPSERT: &str = "mcp.upsert";
    /// 删除 MCP 服务器（写）：`{server_id, confirm: true}`；连同专用密钥、信任、规则一起删。没带 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const MCP_DELETE: &str = "mcp.delete";
    /// 写 MCP 专用密钥（写）：`{server_id, key, value}`，值只进钥匙串，回 `{secrets: [{key, name, set}]}`。
    pub const MCP_SECRET_SET: &str = "mcp.secret.set";
    /// 删 MCP 专用密钥（写）：`{server_id, key}`，回 `{secrets}`。
    pub const MCP_SECRET_DELETE: &str = "mcp.secret.delete";
    /// CLI 启停（能力 `cli.manage`，写）：`{name, enabled}`，回这一项的视图。
    pub const CLI_SET_ENABLED: &str = "cli.set_enabled";
    /// 重新检测 CLI（写）：`{name?}`，给了名字回这一项的视图，否则回 `{items}`。
    pub const CLI_REDETECT: &str = "cli.redetect";
    /// CLI 详情：`{name}`，现场跑一次版本探测（不落盘），回 `{item, probe: {found?, path?, exit_code?, stdout_head?, stderr_tail?, probe_failed?, on_demand?, checked_at}}`（按需下载的条目只回 `on_demand`；起不来或超时回 `probe_failed`）；输出已截断、脱敏。
    pub const CLI_DETAIL: &str = "cli.detail";
}

/// 推送事件名。
pub(super) mod events {
    /// 管理面的写操作成功后广播：`{kind, id?}`。客户端重拉 `manage.list`，「/」菜单重拉 `capabilities.list`；不认识的客户端忽略。
    pub const MANAGE_CHANGED: &str = "manage_changed";
}

/// 桥自己的错误码（§74）；服务层的错误照搬它们自己的 code。
pub(super) mod codes {
    /// 破坏性操作（如 `mcp.delete`）没带 `confirm: true`，什么都没做。
    /// 处理：先让用户确认，再带 `confirm: true` 重调。
    pub const MANAGE_CONFIRM_REQUIRED: &str = "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED";
    /// `cli.login.start` 带了 `step: "setup"`，但这个 CLI 条目没有初始化步骤。
    /// 处理：不带 `step` 直接登录。
    pub const CLI_SETUP_UNAVAILABLE: &str = "TUI_BRIDGE_CLI_SETUP_UNAVAILABLE";
}
