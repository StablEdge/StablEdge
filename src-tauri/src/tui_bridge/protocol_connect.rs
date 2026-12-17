//! 连接中心、渠道与插件管理（方案 C t1d）的线上常量：方法名、桥自己的错误码
//! （`docs/error-codes.md` §78）。经 `protocol::connect` 再导出，分派在 `tui_bridge/manage/connect.rs`。
//!
//! 和 `protocol.rs` 一样，`scripts/gen-bridge-protocol-doc.mjs` 扫描 `tui_bridge/protocol*.rs`
//! 生成 `docs/桥协议.md`：常量上的 `///` 注释就是文档里的说明，错误码注释里以「处理：」开头的
//! 一行进「客户端怎么处理」一栏。这一族的方法名、能力串和码里都不出现渠道名：哪个渠道能扫码由
//! 宿主的 `provider_caps` 判，客户端只看 `channel.list` 回的 `qr_login`。

/// 方法名。
pub(super) mod methods {
    /// 连接与账号中心总览（`{}` → ConnectHubOverview，不含令牌或密钥）。
    pub const CONNECT_OVERVIEW: &str = "connect.overview";
    /// 渠道总览：`{}` → `{enabled, connector, accounts[], providers[]}`；`providers[]` 每项带 `qr_login`（能不能扫码接入）。
    pub const CHANNEL_LIST: &str = "channel.list";
    /// 启用 / 停用一个渠道账号：`{account_id, provider?, enabled}` → 同 `channel.list`。连接器要重启才按新设置带账号。
    pub const CHANNEL_ACCOUNT_SET_ENABLED: &str = "channel.account.set_enabled";
    /// 填凭据新建账号：`{provider, account_id, secret, model_key, permission?}` → 同 `channel.list`。扫码渠道走 `channel.login.*`。
    pub const CHANNEL_ACCOUNT_CREATE: &str = "channel.account.create";
    /// 删除账号（连同凭据、待审、续传进度）：`{provider, account_id, confirm: true}` → 同 `channel.list`；缺 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const CHANNEL_ACCOUNT_DELETE: &str = "channel.account.delete";
    /// 启动连接器（只带已启用且录了凭据的账号）：`{}` → `{connector}`。
    pub const CHANNEL_CONNECTOR_START: &str = "channel.connector.start";
    /// 停止连接器：`{}` → `{connector}`。
    pub const CHANNEL_CONNECTOR_STOP: &str = "channel.connector.stop";
    /// 名单外来敲门的会话：`{}` → `{peers: PendingPeer[]}`（只有路由标识，没有消息正文）。
    pub const CHANNEL_PEERS_PENDING: &str = "channel.peers.pending";
    /// 放行：`{account_id, peer_id}` → `{peers}`（剩下的待审）。
    pub const CHANNEL_PEERS_APPROVE: &str = "channel.peers.approve";
    /// 忽略（不写名单，对方再发会再出现）：`{account_id, peer_id}` → `{peers}`。
    pub const CHANNEL_PEERS_IGNORE: &str = "channel.peers.ignore";
    /// 取码开始扫码：`{provider, account_id?}`（带 `account_id` 是在已有账号上重新扫码）→ `{session_id, qr_modules}`。码内容带登录令牌，宿主只给画好的模块矩阵。
    pub const CHANNEL_LOGIN_START: &str = "channel.login.start";
    /// 轮询一轮（宿主最多挂约 35 秒）：`{session_id, verify_code?}` → `{state, account_id?}`；`state` 取 `waiting` / `scanned` / `need_verify_code` / `verify_code_blocked` / `expired` / `already_bound` / `confirmed`。
    pub const CHANNEL_LOGIN_POLL: &str = "channel.login.poll";
    /// 用扫到的凭据建号或换凭据：`{session_id, account_id?, model_key?, permission?, confirm_identity_change?}` → 同 `channel.list`。扫码人换了号回服务层原码，用户确认后带 `confirm_identity_change: true` 重调。
    pub const CHANNEL_LOGIN_FINISH: &str = "channel.login.finish";
    /// 放弃这次扫码：`{session_id}` → `{}`。
    pub const CHANNEL_LOGIN_CANCEL: &str = "channel.login.cancel";
    /// 已装插件：`{}` → `{plugins[]}`，每项 `{plugin_id, name, version, status, source, builtin, removable}`。
    pub const PLUGIN_LIST: &str = "plugin.list";
    /// 启用：`{plugin_id, replace_conflicts?}` → 插件项。顶栏分区被占时回服务层原码并带 `conflicts[]`，用户确认替换后带 `replace_conflicts: true` 重调。
    pub const PLUGIN_ENABLE: &str = "plugin.enable";
    /// 停用：`{plugin_id}` → 插件项。
    pub const PLUGIN_DISABLE: &str = "plugin.disable";
    /// 卸载：`{plugin_id, purge_data, confirm: true}` → `{}`；`purge_data` 为真时连凭据和数据一起删。缺 `confirm` 回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`。
    pub const PLUGIN_UNINSTALL: &str = "plugin.uninstall";
    /// 安装前预览本机包：`{package_path}`（绝对路径，`.seplugin`）→ `{preview_id, plugin_id, name, version, signature, upgrade_from?, permissions{required[], optional[]}, trusted_workers[], credential_changes[]}`；`signature` 取 `official` / `unsigned` / `invalid`。
    pub const PLUGIN_INSTALL_PREVIEW: &str = "plugin.install.preview";
    /// 安装：`{preview_id, package_path, developer_mode, granted_optional_permissions[], approve_trusted_workers, confirm: true}` → 插件项。未签名包要 `developer_mode` 且宿主设置允许未签名插件。
    pub const PLUGIN_INSTALL: &str = "plugin.install";
    /// 远端控制总开关（能力 `channel.control`）：`{enabled, confirm?}` → 同 `channel.list`。关掉要 `confirm: true`，
    /// 没带回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带 `enabled_accounts`（会一起停收消息的已启用账号数，同图形版
    /// 确认框）。从关变开时连接器没在跑就启动它（同图形版）；起不来不报错，原因看各账号的 `inbound_status`。
    pub const CHANNEL_MASTER_SET: &str = "channel.master.set";
    /// 改一个账号的设置（能力 `channel.control`）：`{account_id, provider?, model_key?, permission?, allow_send_files?,
    /// peer_approval?, proxy_url?, confirm?}`，只改给了的项；`model_key` / `proxy_url` 给 `null` 或空串表示清掉。
    /// 改成 `full` 权限档要 `confirm: true`（同图形版的二次确认），没带回 `TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED`，错误对象带
    /// `permission`。→ 同 `channel.list`。连接器要重启才按新设置带账号。
    pub const CHANNEL_ACCOUNT_UPDATE: &str = "channel.account.update";
    /// 更新账号凭据（能力 `channel.control`）：`{account_id, provider?, secret}`，只进系统凭据管理器，不落库、不写日志；
    /// 空串表示清除。凭据形状不对回 `CHANNEL_SECRET_INVALID`。→ 同 `channel.list`。重启连接器后生效。
    pub const CHANNEL_ACCOUNT_SET_SECRET: &str = "channel.account.set_secret";
    /// 重载连接器（能力 `channel.control`，同图形版「立即重试」「测试连接」）：先停再起，`{}` → `{connector}`。
    pub const CHANNEL_CONNECTOR_RESTART: &str = "channel.connector.restart";
    /// 诊断信息（能力 `channel.control`，同图形版「复制诊断信息」）：`{}` → `{diagnostics, text}`；`diagnostics` 是
    /// `{enabled, status, accounts[{provider, accountId, enabled, permission, modelSet, sessions}]}`，`text` 是它缩进
    /// 两格的 JSON 文本。不含凭据、会话 id 与备注。
    pub const CHANNEL_DIAGNOSTICS: &str = "channel.diagnostics";
}

/// 桥自己的错误码（§78，对齐稿原列 §74）；服务层的错误照搬它们自己的 code。
pub(super) mod codes {
    /// `plugin.install.preview` / `plugin.install` 的包路径不合法：不是本机绝对路径、不存在、是符号链接、不是普通文件、扩展名不是 `.seplugin` 或读不了。`error` 另带 `path`。
    /// 处理：把 `message` 给用户看，让用户改路径再试；超过大小上限和包本身的格式、签名问题回服务层的 `PLUGIN_*`（同图形版）。
    pub const PLUGIN_PACKAGE_INVALID: &str = "TUI_BRIDGE_PLUGIN_PACKAGE_INVALID";
    /// `plugin.install` 的 `preview_id` 过期或不认识，或预览之后包文件、路径变了（摘要对不上）；什么都没装。
    /// 处理：重新 `plugin.install.preview`，让用户按新的预览再确认。
    pub const MANAGE_STALE: &str = "TUI_BRIDGE_MANAGE_STALE";
    /// `channel.login.start` 的渠道不支持扫码登录（看 `channel.list` 的 `providers[].qr_login`）。`error` 另带 `provider`。
    /// 处理：改走 `channel.account.create` 填凭据。
    pub const CHANNEL_LOGIN_UNSUPPORTED: &str = "TUI_BRIDGE_CHANNEL_LOGIN_UNSUPPORTED";
}
