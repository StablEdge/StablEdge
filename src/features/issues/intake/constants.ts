import type {
  GithubCredentialKind,
  IntakeMode,
  IntakeSource,
  IntakeSuggestion,
  Tier,
} from "../../../generated/commands";
import { PLATFORM_SPECS } from "../../../generated/platformSpec";
import { ISSUE_ERROR } from "../../../platform/issueErrorCodes";
import type { WritebackState } from "../../../platform/issueWritebackCommands";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { AssigneeValue } from "../assigneeValue";
import type { SettingsTab } from "../../settings/navigation";
import type { ToneTagTone } from "../../../shared/ui/ToneTag";

/** 任务页里「待接入」这一页签的 id（不属于任务分组，单独处理）。 */
export const INTAKE_TAB = "intake";
export type IntakeTab = typeof INTAKE_TAB;

/** 待接入页 i18n key 前缀（namespace 同任务页 `pages`）。 */
export const INTAKE_I18N_PREFIX = "issues.intake";
/** 设置页 i18n key 前缀（namespace `settings`）。 */
export const INTAKE_SETTINGS_I18N_NS = "settings";
export const INTAKE_SETTINGS_I18N_PREFIX = "issueIntake";

/** 列表默认只看待处理的；切到「全部」时连已接入 / 已拒绝一起列（看回复状态与回执）。 */
export const INTAKE_DEFAULT_PENDING_ONLY = true;

export const INTAKE_MODES: readonly IntakeMode[] = ["off", "observe", "auto"];
/**
 * 接单模式默认值，与宿主 `src-tauri/src/issues/intake/settings.rs` 里 `IntakeSettings::default`
 * 同值。是默认值时待接入组头不挂模式标签。
 */
export const INTAKE_DEFAULT_MODE: IntakeMode = "observe";

export const SUGGESTION_TONE: Record<IntakeSuggestion, ToneTagTone> = {
  accept: "success",
  reject: "warning",
  unknown: "neutral",
};

/** 回复 / 回写状态的标签色；`draft`（等本人确认）、`skipped`（本人选了不回写）是 Q175-D4 新增。 */
export const REPLY_TONE: Record<WritebackState, StatusTagTone> = {
  draft: "wait",
  pending: "wait",
  claimed: "run",
  sent: "ok",
  failed: "bad",
  skipped: "off",
};

/**
 * Q160：11-04 用户拍板放开，个人版、2C 版都可以从飞书收待办；团队指派（team）、
 * 同事转发（colleague）、飞书项目工作项（feishu_project）仍只给团队版。与宿主
 * `src-tauri/src/issues/intake/constants.rs` 的 `FEISHU_TEAM_ONLY` 同值。
 */
export const FEISHU_TEAM_ONLY = false;

/**
 * 只有团队版才有的来源（个人版有 GitHub 与飞书）。飞书项目工作项来自「任务同步」的拉取；
 * `colleague` 来自同事转发（宿主 `colleague_share_intake_submit`）。
 */
export const TEAM_ONLY_SOURCES: readonly IntakeSource[] = [
  ...(FEISHU_TEAM_ONLY ? (["feishu"] as const) : []),
  "team",
  "feishu_project",
  "colleague",
];

/**
 * 发起人标识本身可读、可以直接显示的来源（GitHub login）。其余来源的 actor 是 uuid / open_id
 * 这类裸 id，界面只显示显示名或兜底文案。查规格表的 `intake.actorReadable`（0.4.7 P1）。
 */
export const READABLE_ACTOR_SOURCES: readonly IntakeSource[] = PLATFORM_SPECS.filter(
  (row) => row.intake.actorReadable,
).map((row) => row.id);
/**
 * 标题回退到原文时剥掉的 @ 占位符（连同后面的空白）：IM 消息原文里 @ 某人写成 `@_user_1`、
 * @ 所有人写成 `@_all`。只对规格表里 `caps.channelIntake` 的来源生效（见 `intakeHeadline`）。
 */
export const MENTION_PLACEHOLDER_PATTERN = /@_(?:user_\d+|all)(?![\w])\s*/g;
export const COLLEAGUE_SOURCE: IntakeSource = "colleague";
/** 发起人兜底文案与附言标签的 i18n key（namespace `pages`）。 */
export const INTAKE_ACTOR_FALLBACK_COLLEAGUE_KEY = "issues.intake.actorFallback.colleague";
export const INTAKE_ACTOR_FALLBACK_EXTERNAL_KEY = "issues.intake.actorFallback.external";
export const INTAKE_SOURCE_KEY_PREFIX = "issues.intake.source.";
export const INTAKE_NOTE_KEY = "issues.intake.note";

/** sidecar 研判路由的配置类错误码（与宿主 `intake/constants.rs`、sidecar 逐字一致）。 */
export const INTAKE_JUDGE_NO_MODEL = "INTAKE_JUDGE_NO_MODEL";
export const INTAKE_JUDGE_CREDENTIALS = "INTAKE_JUDGE_CREDENTIALS";
/** 模型服务连不上 / 超时（sidecar `issue_intake_routes.py`）。 */
export const INTAKE_JUDGE_UPSTREAM = "INTAKE_JUDGE_UPSTREAM";
/** 研判失败的提示文案 key（namespace `pages`）；其他码沿用 `issues.intake.judge.failed`。 */
export const INTAKE_JUDGE_FAILED_KEY = "issues.intake.judge.failed";
export const INTAKE_JUDGE_NO_MODEL_KEY = "issues.intake.judgeFailure.noModel";
export const INTAKE_JUDGE_CREDENTIALS_KEY = "issues.intake.judgeFailure.credentials";
export const INTAKE_JUDGE_UPSTREAM_KEY = "issues.intake.judgeFailure.upstream";
/** 失败卡片里「不影响接入」的说明与「重试研判」按钮。 */
export const INTAKE_JUDGE_NOT_BLOCKING_KEY = "issues.intake.judgeFailure.notBlocking";
export const INTAKE_JUDGE_RETRY_KEY = "issues.intake.judgeFailure.retry";
/** 「去设置」入口的文案 key 与目标设置页（模型与 Agent › 模型）。 */
export const INTAKE_JUDGE_OPEN_SETTINGS_KEY = "issues.intake.judgeFailure.openSettings";
export const INTAKE_JUDGE_SETTINGS_TAB: SettingsTab = "agent.model";

/**
 * 接单回写实际会用的 GitHub 凭据来源（宿主 `IntakeSettingsView.githubWritebackCredential.kind`）。
 * 只认代码托管账号：`none` 时保存后提示去连接；`unknown`（存储读不了）宁可不提示。
 */
export const GITHUB_CREDENTIAL_KIND = {
  FORGE: "forge",
  NONE: "none",
  UNKNOWN: "unknown",
} as const satisfies Record<string, GithubCredentialKind>;
/**
 * 校验结果里代码托管账号的两个具名问题（Q301）：显示「去连接代码托管账号」入口（`IntakeForgeHint`，
 * 打开连接向导）。
 */
export const INTAKE_FORGE_PROBLEM_CODES: readonly string[] = [
  ISSUE_ERROR.ISSUE_INTAKE_FORGE_ACCOUNT_MISSING,
  ISSUE_ERROR.ISSUE_INTAKE_FORGE_ACCOUNT_UNVERIFIED,
];
/** 具名问题的文案 key 前缀（namespace `settings`，后接问题码）；没有文案的码只显示码本身。 */
export const INTAKE_PROBLEM_KEY_PREFIX = "issueIntake.problem.";

/** 设置页名单文本区：一行一条。 */
export const LIST_LINE_SEPARATOR = "\n";

/** 档位从低到高（与宿主 `Tier::ALL` 同序）；接入时只能选不超过 `capTier` 的档位。 */
export const TIER_ORDER: readonly Tier[] = [
  "read_only",
  "local_edit",
  "commit",
  "push_pr",
  "merge",
  "external_message",
  "production",
];

/** 外部链接只在是网页地址时可点（飞书的 `feishu:` 链接只展示）。 */
export const EXTERNAL_LINK_PREFIX = "https://";

/** 外部来源交给 Agent（Q175-D5）的档位上限，与宿主 `EXTERNAL_HANDOFF_CAP` 同值。 */
export const EXTERNAL_HANDOFF_CAP: Tier = "local_edit";
/** 外部来源负责人的初始值：本人；验收人只能是本人（弹出层不给验收人）。 */
export const HANDOFF_DEFAULT_PICK = {
  assignee: "self",
  assigneeThread: "",
  reviewer: "human",
  reviewerThread: "",
} as const satisfies AssigneeValue;
/** 交给 Agent 时的说明与封顶提示（namespace `pages`）。 */
export const HANDOFF_HINT_KEY = "issues.intake.handoffHint";
export const HANDOFF_CAP_HINT_KEY = "issues.intake.handoffCapHint";
