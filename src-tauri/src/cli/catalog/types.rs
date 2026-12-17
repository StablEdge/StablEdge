//! 推荐目录的数据结构（方案 §A3、§2.2、§A7）。
//!
//! - 目录条目（[`CatalogItem`]）是宿主内置的只读数据，从 `data/*.json` 解析，不落盘、不进登记表；
//! - 前端只拿只读视图（[`CliCatalogView`] 等，经 specta 导出），不拿命令模板；
//! - 登录状态（[`CliAuthStatus`]）只在宿主内存，经 `cli_catalog_status` 查询、`cli_auth_changed` 广播。
//!
//! 供应商差异只在数据文件里；这里和业务代码都不按条目 id 分支。

use super::super::install::dto::InstallSource;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;

/// 一个目录条目：本机 CLI，或远程 MCP 连接（`kind` 区分）。
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CatalogItem {
    /// 装箱：本机 CLI 条目比远程 MCP 条目大得多（clippy large_enum_variant）。
    Cli(Box<CliCatalogEntry>),
    RemoteMcp(RemoteMcpCatalogEntry),
}

impl CatalogItem {
    pub fn id(&self) -> &str {
        match self {
            Self::Cli(entry) => &entry.id,
            Self::RemoteMcp(entry) => &entry.id,
        }
    }
}

/// 本机 CLI 条目（§2.2 字段；`clear_env`、`preset_summary`、`pending_verification` 是本期补的，见报告）。
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct CliCatalogEntry {
    pub id: String,
    pub display_name_key: String,
    /// 安装来源，沿用现有 `InstallSource`（npm 一律按全局安装，不走 npx）。
    pub source: InstallSource,
    pub package: String,
    /// 精确版本，不接受 `latest` 或范围。
    pub version: String,
    /// 期望的命令名，也是登记表里的名字。
    pub bin: String,
    /// 安装时额外加的环境变量。
    #[serde(default)]
    pub install_env: BTreeMap<String, String>,
    /// 我们执行它（状态查询、设备码登录）时叠加的环境变量；可见终端登录不叠加（会关掉交互提示）。
    #[serde(default)]
    pub run_env: BTreeMap<String, String>,
    /// 我们执行它时从继承环境里去掉的变量（如令牌类变量，凭据只用 CLI 自己存的）。
    #[serde(default)]
    pub clear_env: Vec<String>,
    /// 取版本的参数；当前检测固定跑 `--version`，数据里写别的会被目录校验拒绝。
    pub version_probe: Vec<String>,
    /// 支持的版本范围，形如 `>=1.0.100 <1.1.0`（只认 `>=` 与 `<`）。
    pub supported: String,
    pub login: LoginSpec,
    pub auth_status: AuthStatusSpec,
    /// 以本人账号运行：外部会话一律禁用（闸门在 P3）。目录只给这一位；写 / 禁用规则唯一来源是
    /// `cli/identity_rules.json`（同 id 条目，`catalog_tests` 守一一对应）。
    pub identity_bearing: bool,
    /// 界面上的「预置用途」文案键（P8 补文案）。
    pub preset_summary_key: String,
    /// 登记表里新条目的用途说明（进 `<cli_index>` 给模型看，中英合写）。
    pub preset_summary: String,
    /// 还没经 P0 实测核实的字段名（只做标注，不影响行为）。
    #[serde(default)]
    pub pending_verification: Vec<String>,
}

/// 登录方式（§2.4）。
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LoginSpec {
    /// 后台跑 `start` 取授权链接和设备码，再跑 `poll`（参数里的 `{device_code}` 占位替换成设备码）等结果。
    DeviceCode {
        start: Vec<String>,
        poll: Vec<String>,
        verification_url_pointer: String,
        device_code_pointer: String,
        /// 首次使用前的初始化命令（在可见终端里跑），没有则为空。
        #[serde(default)]
        setup: Option<Vec<String>>,
    },
    /// 在可见终端窗口里跑 CLI 自己的登录命令，用户在窗口里完成。
    Terminal { argv: Vec<String> },
}

/// 只读状态命令和成功判定。
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct AuthStatusSpec {
    pub argv: Vec<String>,
    pub success: AuthSuccess,
    /// 账号显示名在 stdout JSON 里的位置；没有则不显示账号。
    #[serde(default)]
    pub account_pointer: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AuthSuccess {
    /// 退出码 0 = 已登录，非 0 = 未登录。
    ExitCode,
    /// stdout 是 JSON，`pointer` 处的值等于 `equals` 即已登录。
    JsonPointer {
        pointer: String,
        equals: serde_json::Value,
    },
}

/// 远程 MCP 条目（§A7）：连接和登录走 P2b 的通用 MCP OAuth，本模块只登记数据。
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct RemoteMcpCatalogEntry {
    pub id: String,
    pub display_name_key: String,
    pub url: String,
    pub oauth: RemoteMcpOAuth,
    /// 同上：写 / 禁用工具在 `cli/identity_rules.json` 同 id 条目的 `write_tools` / `denied_tools`。
    pub identity_bearing: bool,
    /// 一个工作区一条服务器记录。
    pub per_workspace: bool,
    /// 同步要用的工具（候选名任一存在即可）和必需参数键，连接后核对 `tools/list`。
    #[serde(default)]
    pub required_tools: Vec<RequiredTool>,
    #[serde(default)]
    pub pending_verification: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct RemoteMcpOAuth {
    pub scopes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct RequiredTool {
    pub tools: Vec<String>,
    pub args: Vec<String>,
}

// ---------------- 前端只读视图（specta 导出，camelCase） ----------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliCatalogKind {
    Cli,
    RemoteMcp,
}

/// 登录按钮走哪条路；`mcp_oauth` 由前端调 P2b 的 MCP OAuth 命令，不经本模块。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliCatalogLoginKind {
    DeviceCode,
    Terminal,
    McpOauth,
}

/// 目录条目的只读视图 + 本机登记情况。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogView {
    pub id: String,
    pub kind: CliCatalogKind,
    pub display_name_key: String,
    pub identity_bearing: bool,
    pub login: CliCatalogLoginKind,
    /// 有首次初始化步骤（`cli_catalog_login` 传 `step=setup`）。
    pub has_setup: bool,
    /// CLI：`npm` / `winget` / `pip`；远程 MCP 为空。
    pub source: Option<String>,
    pub package: Option<String>,
    pub version: Option<String>,
    pub bin: Option<String>,
    pub supported: Option<String>,
    pub preset_summary_key: Option<String>,
    /// 远程 MCP 的端点。
    pub url: Option<String>,
    /// 登记表里对应的条目名（`catalog_id` 指向本条目，或同名）；没装为空。
    pub registered_name: Option<String>,
    pub pending_verification: Vec<String>,
}

/// 一键安装前展示给用户的计划（§2.3 第 2 步）：将执行的程序、参数、来源和风险码。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogPlanView {
    pub catalog_id: String,
    pub command: String,
    pub args: Vec<String>,
    pub source: String,
    pub version: String,
    /// 安装时额外加的环境变量名（值不显示）。
    pub install_env_names: Vec<String>,
    pub risk: Vec<String>,
}

/// `cli_catalog_install` 的结果：`installed=false` 表示沿用了已装好的同名 CLI。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogInstallResult {
    pub entry: super::super::types::CliToolEntry,
    pub installed: bool,
}

/// `cli_catalog_login` 第几步：首次初始化（可见终端）或登录。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliLoginStep {
    Setup,
    #[default]
    Login,
}

/// `cli_catalog_login` 的结果：设备码类给授权链接（前端用系统浏览器打开），终端类只说已打开窗口。
/// `expiresInSecs`：宿主最多等多久（P8 H6，倒计时用）；旧数据没有为 `None`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CliLoginStarted {
    DeviceCode {
        #[serde(rename = "verificationUrl")]
        verification_url: String,
        #[serde(default, rename = "expiresInSecs")]
        expires_in_secs: Option<u32>,
    },
    Terminal {
        #[serde(default, rename = "expiresInSecs")]
        expires_in_secs: Option<u32>,
    },
}

/// 登录状态（§2.4 状态展示）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliAuthState {
    NotInstalled,
    LoggedOut,
    LoggedIn,
    /// 同步时遇到认证失败（由 P4 同步执行器置位）。
    NeedsRelogin,
    UnsupportedVersion,
    /// 登录流程进行中。
    LoggingIn,
    /// 状态命令跑不起来、超时或输出看不懂。
    Unknown,
}

/// 登录状态（只在宿主内存）；也是 `cli_auth_changed` 的 payload。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliAuthStatus {
    pub catalog_id: String,
    pub state: CliAuthState,
    pub account_label: Option<String>,
    pub checked_at: i64,
}
