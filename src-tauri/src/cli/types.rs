//! 本地 CLI 的 Tauri 命令 DTO（camelCase，与 `McpServerSummary` 同风格，经 specta 导出给前端）；
//! 网关 DTO（snake_case，不导出 specta）在 [`super::gateway_types`]。
//! 字段与取值以 `w4a-cli-contract.md` §2 为准。

use serde::{Deserialize, Serialize};
use specta::Type;

/// 条目来源：扫描发现，或用户手动添加。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliToolSource {
    Scanned,
    Manual,
}

/// 最近一次检测结果：已安装、PATH 里找不到、找到了但 `--version` 失败或超时；
/// npx 条目在 `npm view` 确认版本存在后记为 `on_demand`（调用时由 npx 按需下载）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum CliToolStatus {
    Installed,
    NotFound,
    Error,
    OnDemand,
}

/// 旧登记表没有 `npxIgnoreScripts` 时按安全一侧（不跑安装脚本）读。
fn ignore_scripts_by_default() -> bool {
    true
}

/// 登记表里的一条 CLI；密钥只记变量名，值在钥匙串（`secret_env`），从不落进登记表。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliToolEntry {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub secret_env_names: Vec<String>,
    #[serde(default)]
    pub enabled: bool,
    pub source: CliToolSource,
    pub status: CliToolStatus,
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    /// npx 包 `<包名>@<精确版本>`；有值时 `path` 由宿主填成本机 npx 的路径。
    #[serde(default)]
    pub npx_spec: Option<String>,
    /// 为真时调用带 `npm_config_ignore_scripts=true`（不跑包的安装脚本）。
    #[serde(default = "ignore_scripts_by_default")]
    pub npx_ignore_scripts: bool,
    /// 登记的路径在安装目录的内置运行时（node / python / git）里：应用升级或重装会把它覆盖掉。
    /// 每次读登记表时按当前资源目录重新判定（[`super::store::load`]），前端据此提示「重新安装到新位置」。
    #[serde(default)]
    pub in_bundled_runtime: bool,
    /// 从推荐目录一键安装 / 绑定时记的目录条目 id（0.4.7 P2，方案 §A3）；手动添加、扫描来的为空。
    /// 旧登记表没有这个字段，读作空。
    #[serde(default)]
    pub catalog_id: Option<String>,
}

/// 可用 CLI（已启用且已安装）：F17「已装载 › 全部」视图用，和 `/secure/cli/index` 同一份筛选。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliAvailableTool {
    pub name: String,
    pub summary: String,
    pub version: Option<String>,
    pub path: Option<String>,
    pub secret_env_names: Vec<String>,
    /// 模型在 terminal 里怎么调它：可执行文件名，或 `npx --yes [--ignore-scripts] <spec>`。
    pub invocation: String,
}

/// 手动添加；没给 path 时按 name 在 PATH 里找。`npx_spec` 与 `path` 互斥。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliToolInput {
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub secret_env_names: Option<Vec<String>>,
    #[serde(default)]
    pub npx_spec: Option<String>,
    /// 省略视为 true。
    #[serde(default)]
    pub npx_ignore_scripts: Option<bool>,
}

/// 修改：字段为 None 表示不改。来源创建后不能改，只能改条目当前来源下的字段：
/// 本机路径条目的 path 给空串表示清空（回到按名字在 PATH 里找），传非空 `npx_spec` 拒绝；
/// npx 条目只能换 spec，传非空 path 或把 `npx_spec` 清空都拒绝（invalid-input）。
/// npx 条目省略 `npx_ignore_scripts` 时视为 true。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliToolPatch {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub secret_env_names: Option<Vec<String>>,
    #[serde(default)]
    pub npx_spec: Option<String>,
    #[serde(default)]
    pub npx_ignore_scripts: Option<bool>,
}

/// `cli_catalog_changed` 的 payload，与 `McpCatalogChangedPayload` 同形（`server_id` 对应 `name`，
/// 空串表示整表）。前端只拿它当刷新信号。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CliCatalogChangedPayload {
    pub name: String,
    pub new_tools: u32,
    pub changed_tools: u32,
    pub removed_tools: u32,
}
