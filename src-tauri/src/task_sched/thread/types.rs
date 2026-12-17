//! 对话定时的对外类型（C0 契约）：规则入参、规范化规则、命令 DTO、事件 payload 与业务错误。
//! 字段 snake_case；状态类字段导出为 `string`，取值见 [`super::vocab`]，前端用守卫收窄。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::codes;

/// 工具 / 网关入参 `when`：恰好一个键（serde 外部标签），对应 [`super::vocab`] 的规则形态。
///
/// - `{"in_minutes": 90}` → `once` / `instant:<utc_ms>`
/// - `{"at": "2039-03-01T09:00"}`（本地墙钟；带偏移时先换成该时刻在 `timezone` 下的墙钟）→ `once` / `at:…`
/// - `{"every_minutes": 30}` → `interval` / `30`
/// - `{"hourly": {"every_hours": 2, "minute": 15}}` → `daily` / `hourly:2@15`
/// - `{"daily": "09:00"}` → `daily` / `09:00`
/// - `{"weekly": {"days": ["mon","fri"], "time": "09:00"}}` → `daily` / `weekly:1,5@09:00`
/// - `{"monthly": {"day": 1, "time": "09:00"}}` → `daily` / `monthly:1@0@09:00`
/// - `{"yearly": {"month": 2, "day": 29, "time": "09:00"}}` → `daily` / `yearly:02-29@09:00`
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum ScheduleWhen {
    InMinutes(u32),
    At(String),
    EveryMinutes(u32),
    Hourly(HourlyWhen),
    Daily(String),
    Weekly(WeeklyWhen),
    Monthly(MonthlyWhen),
    Yearly(YearlyWhen),
}

/// 每 N 小时（缺省 1，取值 1～23）在第 `minute` 分触发，按登记时区墙钟、从当天 00:MM 起算。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct HourlyWhen {
    #[serde(default)]
    pub every_hours: Option<u32>,
    pub minute: u32,
}

/// 每周：`days` 取 `mon`～`sun`（至少一个，重复忽略），`time` 为 `HH:MM`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct WeeklyWhen {
    pub days: Vec<String>,
    pub time: String,
}

/// 每月第 `day` 天（1～31，超过当月天数钳到月末）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct MonthlyWhen {
    pub day: u32,
    pub time: String,
}

/// 每年 `month` 月 `day` 日（2 月 29 日在平年钳到 2 月 28 日）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub struct YearlyWhen {
    pub month: u32,
    pub day: u32,
    pub time: String,
}

/// 规范化后的落库形态（`rule_kind` / `rule_expr` / IANA `timezone`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct NormalizedRule {
    pub rule_kind: String,
    pub rule_expr: String,
    pub timezone: String,
}

/// 一次触发时刻：UTC 毫秒加上它在定时项时区下的本地日期分量，供确认卡渲染
/// 「2039 年 3 月 1 日 星期二 09:00（14 年后）」。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ScheduleNextRun {
    pub at_ms: i64,
    pub year: i32,
    pub month: u32,
    pub day: u32,
    /// ISO 星期：1 = 周一 … 7 = 周日。
    pub weekday: u32,
    pub hour: u32,
    pub minute: u32,
    /// 距现在的整日历年数（不足一年为 0）。
    pub years_from_now: u32,
    /// `years_from_now >= THREAD_SCHEDULE_YEARS_HINT_MIN_YEARS` 时为 true，前端才显示「N 年后」。
    pub show_years_from_now: bool,
}

/// 规则的自然语言描述：i18n `key` 加参数（参数名见 `vocab::SUMMARY_PARAM_*`），由前端渲染。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct RuleSummary {
    pub key: String,
    pub params: BTreeMap<String, String>,
}

/// 一个定时项：表 `thread_schedule` 的全部列加派生字段。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadScheduleDto {
    pub id: String,
    pub thread_id: String,
    pub workspace_id: Option<String>,
    pub title: String,
    pub prompt: String,
    pub rule_kind: String,
    pub rule_expr: String,
    pub timezone: String,
    /// `origin_thread` / `new_thread`。
    pub target: String,
    /// `read-only` / `workspace-write` / `full`。
    pub permission_profile: String,
    /// `active` / `paused` / `cancelled`。重复定时不过期，只能手动取消或随对话删除；
    /// 单次跑完直接删行。paused 时 tick 不入队、不补跑。
    pub status: String,
    pub next_due_at: Option<i64>,
    pub jitter_ms: i64,
    /// 已运行次数（任务中心「已运行 N 次」）。
    pub run_count: i64,
    /// 上次运行的到点时刻与结果（任务中心「上次运行」）。
    pub last_run_at: Option<i64>,
    pub last_run_status: Option<String>,
    pub confirmed_at: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// 接下来最多 `THREAD_SCHEDULE_NEXT_RUNS_COUNT` 次（已含 jitter；非 active 时为空）。
    pub next_runs: Vec<ScheduleNextRun>,
    pub rule_summary: RuleSummary,
    /// 间隔小于 `THREAD_SCHEDULE_HIGH_FREQUENCY_WARN_MINUTES` 时为 true（只提示，不拦）。
    pub high_frequency: bool,
    /// 每天触发次数（向下取整），只对 interval / hourly 给出。
    pub runs_per_day: Option<u32>,
}

/// 一条运行记录（收件箱条目）。不含租约列。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadScheduleRunDto {
    pub id: String,
    pub schedule_id: String,
    pub source_thread_id: String,
    pub exec_thread_id: Option<String>,
    pub title_snapshot: String,
    pub prompt_snapshot: String,
    pub target: String,
    pub permission_profile: String,
    pub due_at: i64,
    pub started_at: Option<i64>,
    pub finished_at: Option<i64>,
    /// `queued` / `claimed` / `running` / `succeeded` / `failed` / `needs_attention` / `skipped` / `cancelled`。
    pub status: String,
    pub delayed: bool,
    pub error_code: Option<String>,
    /// 被拦下的硬例外 kind 列表（库里存 JSON 数组），没有时为空数组。
    pub attention_reason: Vec<String>,
    pub summary: Option<String>,
    pub unread: bool,
}

/// `thread_schedule_settle` 的结局。前四个是终态（同名运行状态）；`Released` 不是终态：把还没
/// 发出的认领（claimed）放回 queued 并清租约，供别的窗口或下次启动接手。合法转移见
/// `docs/error-codes.md` §9.12。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    /// 这一轮正常结束（只能从 running 来）。
    Succeeded,
    /// 出错 / 超时 / 没能发出；必须带 `error_code`。
    Failed,
    /// 有硬例外被拦下；必须带非空 `attention_reason`（只能从 running 来）。
    NeedsAttention,
    /// 用户停止（输入框停止或定时行停止），不计未读。
    Cancelled,
    /// 认领后还没发出就放弃（对话一直忙、窗口要关）：claimed → queued。
    Released,
}

/// `thread_schedule_claim` 的结果；`new_thread` 去处在认领时建好对话并回填 `exec_thread_id`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ClaimResult {
    pub claimed: bool,
    pub run: Option<ThreadScheduleRunDto>,
}

/// `thread_schedule_runs_list` 的一页：按 `due_at` 降序；`next_before` 传回即取下一页。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct RunsPage {
    pub items: Vec<ThreadScheduleRunDto>,
    pub next_before: Option<i64>,
    pub unread_total: u32,
}

/// `/secure/schedule/preview` 的结果（只校验不落库）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct SchedulePreview {
    pub normalized_rule: NormalizedRule,
    pub next_runs: Vec<ScheduleNextRun>,
    pub rule_summary: RuleSummary,
    /// 同 [`ThreadScheduleDto::high_frequency`]。
    pub high_frequency: bool,
    /// 同 [`ThreadScheduleDto::runs_per_day`]。
    pub runs_per_day: Option<u32>,
}

/// `thread_schedule_changed` 事件：定时项增删改；`reason` 取
/// `created` / `cancelled` / `completed` / `paused` / `resumed` / `updated` / `deleted`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadScheduleChangedPayload {
    pub thread_id: String,
    pub schedule_id: String,
    pub reason: String,
}

/// `thread_schedule_run_changed` 事件：运行记录变化；`status = queued` 兼作投递唤醒信号。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct ThreadScheduleRunChangedPayload {
    pub run_id: String,
    pub schedule_id: String,
    pub source_thread_id: String,
    pub exec_thread_id: Option<String>,
    pub status: String,
    pub delayed: bool,
    pub unread: bool,
}

/// 业务错误：`code` 取 [`codes`]，只有存储故障可重试。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScheduleError {
    pub code: &'static str,
    pub message: String,
}

impl ScheduleError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        debug_assert!(codes::ALL.contains(&code), "unregistered code {code}");
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn retryable(&self) -> bool {
        self.code == codes::SCHEDULE_STORE_FAILED
    }
}

impl From<rusqlite::Error> for ScheduleError {
    fn from(error: rusqlite::Error) -> Self {
        Self::new(codes::SCHEDULE_STORE_FAILED, error.to_string())
    }
}

impl std::fmt::Display for ScheduleError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
