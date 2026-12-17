//! 宿主 → 前端事件的 **payload 结构体**。
//!
//! 每个 `pub struct` 对应 `constants::events::*` 的一条事件，
//! 字段与 `docs/events.md` 中登记的 wire shape 保持一致。
//!
//! 所有结构体同时派生 `specta::Type`，通过 `codegen_commands` 生成 TypeScript
//! 类型（`src/generated/commands.ts`），让 `src/platform/events.ts` 不再手写
//! payload 定义——仅保留事件名常量和 payload map 装配。
//!
//! `agent_stream` 是受控例外（SSE 透传宽 payload），不在此处建模。

use serde::Serialize;

/// `sidecar_ready` 事件 payload。
///
/// `generation` 是这次就绪的 sidecar 代际（每次 spawn 换新，进程内单调）；sidecar 不再监听端口。
/// `version` / `pid` 是目标态字段：宿主当前只填 `generation`，待 P3-1 补齐。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct SidecarReadyPayload {
    pub generation: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
}

/// `sidecar_failed` 事件 payload。
///
/// 字段与 `commands::error::SerializableError` 对齐。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct SidecarFailedPayload {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

/// `sidecar_restarting` 事件 payload：上一代意外退出，宿主正在自动重启。
///
/// `attempt` 是预算窗口内的第几次（从 1 起）；预算用完改发 `sidecar_failed`。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct SidecarRestartingPayload {
    pub attempt: u32,
}

/// `browser_tab_navigated` 事件 payload。
///
/// 宿主 `on_navigation` 回调里发出：`tab_id` 标识哪个浏览器标签、`url` 为页面
/// 跳转后的目标地址（含 path/query，前端据此刷新地址栏/标签名/历史）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabNavigatedPayload {
    pub tab_id: String,
    pub url: String,
}

/// `browser_tab_open_requested` 事件 payload。
///
/// 宿主 `on_new_window` 拦截 `target=_blank` / `window.open` 后发出：`tab_id` 为
/// 发起请求的浏览器标签、`url` 为待打开地址，前端据此在编辑器内新建标签。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabOpenRequestedPayload {
    pub tab_id: String,
    pub url: String,
}

/// `browser_tab_downloaded` 事件 payload。
///
/// 宿主 `on_download` 在原生下载完成后发出：`tab_id` 标识发起下载的浏览器标签、
/// `path` 为落盘绝对路径、`file_name` 为最终文件名（含去重后缀）、`success`
/// 指示下载是否成功。前端据此刷新项目文件树并提示。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabDownloadedPayload {
    pub tab_id: String,
    pub path: String,
    pub file_name: String,
    pub success: bool,
}

/// `browser_tab_title_changed` 事件 payload。
///
/// 宿主 `on_document_title_changed` 回调里发出：`tab_id` 标识浏览器标签、
/// `title` 为页面 `document.title` 当前值（可能为空串，前端按空忽略）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabTitleChangedPayload {
    pub tab_id: String,
    pub title: String,
}

/// `browser_tab_login_form_detected` 事件 payload。
///
/// 宿主消费 `commands::browser_login_detect::LOGIN_DETECT_SCHEME` 伪 scheme
/// 请求后发出：`tab_id` 标识浏览器标签、`domain` 为当前页面 host（不含
/// scheme/path/query），前端据此查询保管箱是否有匹配账号并展示提示条。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabLoginFormDetectedPayload {
    pub tab_id: String,
    pub domain: String,
}

/// `browser_tool_open_requested` event payload.
///
/// Security Gateway emits this when a sidecar browser tool needs the editor to
/// open or activate the Host-managed embedded browser tab for the current
/// thread. The frontend owns editor tab state; the sidecar never talks to UI
/// directly.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserToolOpenRequestedPayload {
    pub thread_id: String,
    pub tab_id: String,
    pub url: String,
    pub activate: bool,
}

/// `browser_tool_close_requested` event payload.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserToolCloseRequestedPayload {
    pub thread_id: String,
    pub tab_id: String,
}

/// `task_due` 事件 payload。
///
/// 调度器已为本次触发预创建 `queued` run 记录（`run_id` 即该记录）；
/// 前端执行完毕后用同一 `run_id` 覆盖写终态记录。
/// `trigger`：调度到期为 `schedule`；终端 `task.run` 在图形版开着窗口时转交过来为 `manual`，
/// 此时 `start_inputs` 是终端给的起始输入（调度时为空表）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct TaskDuePayload {
    pub task_id: String,
    pub run_id: String,
    pub trigger: crate::commands::task_storage::types::TaskTrigger,
    pub start_inputs: serde_json::Map<String, serde_json::Value>,
}

/// `task_run_changed` 事件 payload。
///
/// `status` 为 wire 形状的小写状态名（`queued` / `succeeded` / ...，
/// 与 `task_storage::types::TaskRunStatus` 的 serde 序列化一致）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct TaskRunChangedPayload {
    pub task_id: String,
    pub run_id: String,
    pub status: String,
}

/// `git_repo_changed` 事件 payload（Git 状态栏方案 §7.1）。
///
/// `root` 为发起写操作时前端传入的仓库根；`reason` 为操作名（`commit` / `push` /
/// `merge` 等，取值见 `git_ops::constants::REASON_*`）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct GitRepoChangedPayload {
    pub root: String,
    pub reason: String,
}

/// `agent_thread_idle` 事件：宿主已注销这条对话的流槽，被拒的发送方可以立即重投。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct ThreadIdlePayload {
    // 流槽刚被注销的对话（不带 session_id：那是宿主进程内的实现细节）。
    pub thread_id: String,
    // 注销时刻（Unix 毫秒），进程内严格递增；前端据此去重、判断事件是否晚于自己开始等待。
    pub released_at_ms: i64,
}

/// `browser_tab_agent_acting_started`：Agent 开始操作用户标签（指示条出现）。
/// 不含页面内容、输入文本或 URL。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabAgentActingStartedPayload {
    pub tab_id: String,
    pub thread_id: String,
}

/// `browser_tab_agent_acting_step`：`step` 为步骤文案 i18n key
/// （`click` / `type` / `press_key` / `js` / `navigate` / `scroll`）。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabAgentActingStepPayload {
    pub tab_id: String,
    pub thread_id: String,
    pub step: String,
}

/// `browser_tab_agent_acting_ended`：`reason` ∈ `done` / `error` / `stopped` / `took_over`。
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub struct BrowserTabAgentActingEndedPayload {
    pub tab_id: String,
    pub thread_id: String,
    pub reason: String,
}
