//! 外部任务准入（41-3）的常量：来源准入表、退避、轮询节奏、研判规则与回复文案。

use crate::issues::tier::Tier;

/// 设置表里唯一一行的键。
pub const SETTINGS_KEY: &str = "settings";

/// 触发 id = 前缀 + sha256(来源 \0 链接 \0 评论 id \0 更新时间) 的前若干位十六进制。
pub const TRIGGER_ID_PREFIX: &str = "trg_";
pub const TRIGGER_ID_HEX_CHARS: usize = 40;
pub const TRIGGER_ID_SEPARATOR: &str = "\0";

/// 外部文本入库与送研判的上限（字符）；超出截断并标记。
pub const TEXT_MAX_CHARS: usize = 8_000;
pub const ACTOR_MAX_CHARS: usize = 200;
pub const LINK_MAX_CHARS: usize = 400;
pub const REASON_MAX_CHARS: usize = 1_000;
/// 白名单 / bot 名单 / 仓库 / 群各自最多多少条。
pub const LIST_MAX_ITEMS: usize = 200;
/// 待接入列表一次最多返回多少条（新的在前）。
pub const LIST_PAGE: i64 = 500;

/// 轮询间隔、启动后首轮延迟、游标回退量（补拉重叠窗口，靠确定性 id 去重）。
pub const POLL_INTERVAL_MS: u64 = 60_000;
pub const STARTUP_DELAY_MS: u64 = 5_000;
pub const CURSOR_REWIND_MS: i64 = 10 * 60 * 1_000;
/// 从没拉过的来源，第一次往回看多久。
pub const INITIAL_LOOKBACK_MS: i64 = 24 * 60 * 60 * 1_000;
/// 一轮里每个来源最多翻几页。
pub const POLL_MAX_PAGES: u32 = 10;
/// 一轮里最多研判几条、最多发几条回复。
pub const JUDGE_PER_TICK: usize = 8;
pub const SIDE_EFFECTS_PER_TICK: usize = 16;
/// 「最近研判」摘要里最多带几条错误、每条最多多少字符（完整的只在日志里）。
pub const REPORT_ERROR_MAX_ITEMS: usize = 5;
pub const REPORT_ERROR_MAX_CHARS: usize = 300;

/// 同一外部线程的研判租约：拿到锁的研判这么久没结束视为崩溃，可被别人接手。
pub const JUDGE_LEASE_MS: i64 = 120_000;
/// 研判模型标识的上限（字符），与 `issue_intake_contracts.py` 的 `model_key` 上限一致。
pub const JUDGE_MODEL_KEY_MAX_CHARS: usize = 200;
/// 任务侧指定的代码托管账号标识（`平台 + 主机 + login`）的上限（字符）。
pub const GITHUB_ACCOUNT_KEY_MAX_CHARS: usize = 400;
/// 宿主 → sidecar 研判请求的超时。
pub const JUDGE_TIMEOUT_SECS: u64 = 45;
/// sidecar 研判路由的配置类错误码（与 `issue_intake_routes.py` 逐字一致）：没有模型、凭据租约失败。
pub const INTAKE_JUDGE_NO_MODEL: &str = "INTAKE_JUDGE_NO_MODEL";
pub const INTAKE_JUDGE_CREDENTIALS: &str = "INTAKE_JUDGE_CREDENTIALS";
/// 这些码与 `retryable=true` 一样只延后（保持排队），不直接记研判失败。
pub const DEFERRABLE_JUDGE_CODES: &[&str] = &[INTAKE_JUDGE_NO_MODEL, INTAKE_JUDGE_CREDENTIALS];
/// 自上次「重新研判」起累计延后这么多次后，下一次失败记为研判失败（约每个租约重试一次）。
pub const JUDGE_MAX_DEFERRALS: i64 = 10;
/// 研判失败 / 延后事件里错误文本的上限（字符）；只存码与截断文本，不存外部原文。
pub const JUDGE_ERROR_DETAIL_MAX_CHARS: usize = 200;

/// 回复来源的副作用队列：第 n 次失败取第 n 档退避，超出取最后一档。
pub const SIDE_EFFECT_BACKOFF_MS: &[i64] = &[10_000, 60_000, 300_000, 900_000];
/// 连续失败到这个次数才报错（标为失败、写失败回执、等本人重试）。
pub const SIDE_EFFECT_MAX_ATTEMPTS: i64 = 5;
/// 认领后这么久没结算视为没发出，可被重新认领。
pub const SIDE_EFFECT_CLAIM_LEASE_MS: i64 = 120_000;

/// 准入决定的记账口径（依据路径、规则名、发起人、审计种类）拆在 [`super::decision_constants`]，按原名转出。
pub use super::decision_constants::{
    AUDIT_KIND_INTAKE, AUDIT_REASON_ACCEPTED, AUDIT_REASON_AUTO_ACCEPTED, AUDIT_REASON_REJECTED,
    BASIS_PATH_INTAKE, BASIS_RULE_AUTO_ACCEPT, BASIS_RULE_USER_ACCEPT, DECIDED_BY_AUTO,
    DECIDED_BY_HOST, DECIDED_BY_SELF, SOURCE_ACTOR_SEPARATOR,
};

/// 研判规则：每条启用的规则恰好判一次。id 与 sidecar `INTAKE_RULE_IDS` 一致。
pub const RULE_ACTIONABLE: &str = "actionable_request";
pub const RULE_ADDRESSED: &str = "addressed_to_me";
pub const RULE_FEASIBLE: &str = "feasible_locally";
pub const RULES: &[(&str, &str)] = &[
    (
        RULE_ACTIONABLE,
        "这段文字是否在请求本人完成一件具体的工作？",
    ),
    (
        RULE_ADDRESSED,
        "这件工作是否是对本人（被 @ 或私聊的人）提出的？",
    ),
    (RULE_FEASIBLE, "这件工作能否在代码仓库或本机里完成？"),
];
/// 证据摘录的上限：条数与每条字数。
pub const EVIDENCE_MAX_ITEMS: usize = 5;
pub const EVIDENCE_MAX_CHARS: usize = 300;
pub const SCOPE_MAX_CHARS: usize = 1_000;

/// 拒绝时回复来源的文案（来源是同事，不随界面语言变化）。
pub const REJECT_REPLY_PREFIX: &str = "[StablEdge] 这个任务暂不接手。";
pub const REJECT_REPLY_REASON_LABEL: &str = "原因：";

/// 来源准入表：是否必须 @ 或私聊、默认档位上限（auto 与本人接入都封顶于此）、是否需要团队版。
/// 外部平台（GitHub、飞书、飞书项目及 0.4.7 新接的平台）的这三项在平台规格表里
/// （`issues::platform::table`，[`SourceRule::from_spec`]），这里只留本机 / 团队侧来源的常量。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceRule {
    pub requires_directed: bool,
    pub default_tier: Tier,
    pub team_only: bool,
}

impl SourceRule {
    pub fn from_spec(spec: &crate::issues::platform::PlatformSpec) -> Self {
        Self {
            requires_directed: spec.intake.requires_directed,
            default_tier: spec.intake.default_tier,
            team_only: spec.edition.team_only(),
        }
    }
}

/// 平台规格表里查不到的来源：失败即关闭（要求 @、只读、只给团队版）。正常走不到：内置来源
/// 都有常量或表行，外部来源只能从表里解析出来。
pub const UNKNOWN_SOURCE_RULE: SourceRule = SourceRule {
    requires_directed: true,
    default_tier: Tier::ReadOnly,
    team_only: true,
};

/// Q160：11-04 用户拍板放开，个人版、2C 版都可以从飞书收待办；团队指派、同事转发、
/// 飞书项目工作项仍只给团队版。平台规格表的 `feishu` 行按它取版本开关。
/// 前端 `src/features/issues/intake/constants.ts` 的 `FEISHU_TEAM_ONLY` 必须同值。
pub const FEISHU_TEAM_ONLY: bool = false;
pub const TEAM_RULE: SourceRule = SourceRule {
    requires_directed: true,
    default_tier: Tier::Commit,
    team_only: true,
};

/// 同事转发：只由本人在界面上「加入待办」进来（宿主从 UB 快照构造触发，见 `collab::share::intake`）。
/// 档位上限与团队指派一致，再与策略上限取小；同事 Agent 发起的请求另降到 [`COLLEAGUE_AGENT_CAP`]。
pub const COLLEAGUE_RULE: SourceRule = SourceRule {
    requires_directed: true,
    default_tier: Tier::Commit,
    team_only: true,
};
/// 同事的 Agent 发起的 agent_request（快照里 author_kind=agent）：档位上限降到本地修改。
pub const COLLEAGUE_AGENT_CAP: Tier = Tier::LocalEdit;

/// 视为个人版的 tenant：个人账号、未登录设备默认、本地鉴权。其余 tenant 是团队版。
pub const PERSONAL_TENANTS: &[&str] = &[
    crate::security::principal::PERSONAL_TENANT,
    crate::security::principal::DEFAULT_TENANT,
    LOCAL_TENANT,
];
/// 本地鉴权（不连后端）时的 tenant。
const LOCAL_TENANT: &str = "local";

/// 准入正文里每一段附言的上限（字符）；准入层另有总上限 [`TEXT_MAX_CHARS`]。
pub const TEXT_SECTION_MAX_CHARS: usize = 2_000;
/// 正文段之间的分隔。
pub const TEXT_SECTION_SEPARATOR: &str = "\n\n";
