//! 公开仓库接单（Q308）的常量：外部人员的限流阈值、授权上限、回执与执行时的来源标注。
//!
//! 对面是外部平台上的陌生人，文案不随本机界面语言变化（与拒绝通知、接入回执同口径）。

use crate::issues::tier::Tier;

/// 限流窗口：外部人员的单按最近一小时内入列的条数算。
pub const EXTERNAL_RATE_WINDOW_MS: i64 = 60 * 60 * 1_000;
/// 同一个外部人员在同一个仓库、一个窗口内最多入列几条。
pub const EXTERNAL_MAX_PER_ACTOR_REPO: i64 = 3;
/// 同一个仓库、一个窗口内所有外部人员合计最多入列几条。
pub const EXTERNAL_MAX_PER_REPO: i64 = 20;

/// 外部人员的单接入时最多授予到哪一档：只允许本机修改（不能提交、推送、对外发消息）。
/// `read_only` 什么都改不了，任务无法执行，所以取最低的可执行档 `local_edit`。
pub const EXTERNAL_CAP_TIER: Tier = Tier::LocalEdit;

/// 限流计数用的发起人身份：优先 GitHub 数字 id（改名不变），拿不到才退回 login（小写）。
pub const ACTOR_KEY_ID_PREFIX: &str = "id:";
pub const ACTOR_KEY_LOGIN_PREFIX: &str = "login:";

/// 待接入记录上的可信度标记（`issue_intake_event.kind`），只追加，只给外部人员的单写。
/// detail 是 JSON：`{"trust": "external", "repo": "owner/repo", "actor_key": "id:123"}`，不含正文。
/// `store::SELECT` 与 `rows::ISSUE_SELECT` 里按字面写了这个值，改名要一起改。
pub const EVENT_KIND_ACTOR_TRUST: &str = "actor_trust";
pub const TRUST_DETAIL_TRUST: &str = "trust";
pub const TRUST_DETAIL_REPO: &str = "repo";
pub const TRUST_DETAIL_ACTOR_KEY: &str = "actor_key";

/// 限流日志里的平台名与原因码（只记这些和仓库，不记正文与发起人）。
pub const RATE_LIMIT_LOG_PLATFORM: &str = "github";
pub const RATE_LIMIT_LOG_CODE: &str = "rate_limited";

/// 外部人员的单本人接入后回的一句（只回一次；拒绝、过滤、超限一律不回）。
pub const EXTERNAL_RECEIPT_TEXT: &str = "[StablEdge 自动回复] 已收到，正在处理";

/// 任务描述开头的来源标注：`以下内容来自外部人员（GitHub @xxx），未经核实`。
pub const EXTERNAL_ORIGIN_NOTE_OPEN: &str = "以下内容来自外部人员（";
pub const EXTERNAL_ORIGIN_NOTE_MENTION: &str = " @";
pub const EXTERNAL_ORIGIN_NOTE_CLOSE: &str = "），未经核实";
/// 标注里的平台名（目前只有 GitHub 有公开仓库）。
pub const EXTERNAL_ORIGIN_SOURCE_GITHUB: &str = "GitHub";
