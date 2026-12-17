/**
 * 卡片只读镜像、时间线与批量作答的常量（`constants.ts` 已到常量文件上限，新常量放这里）。
 * 取值与宿主 `thread_question::constants`、sidecar `card_mirror_constants.py` 一致。
 */
import type { StatusTagTone } from "../../../../shared/ui/statusDot";

/** 镜像行在面板上显示的结局。 */
export const MIRROR_STATE = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  ANSWERED: "answered",
  SAVED: "saved",
  EXPIRED: "expired",
  /** 终端前端画不出这张卡（「终端不支持」），不是拒绝也不是作答。 */
  UNSUPPORTED: "unsupported",
  VOID: "void",
} as const;
export type MirrorState = (typeof MIRROR_STATE)[keyof typeof MIRROR_STATE];

/** 宿主写在 `answer_option` 里的结局。 */
export const MIRROR_OUTCOMES: readonly MirrorState[] = [
  MIRROR_STATE.APPROVED,
  MIRROR_STATE.REJECTED,
  MIRROR_STATE.ANSWERED,
  MIRROR_STATE.SAVED,
];
/** 宿主写在 `void_reason` 里、显示为「已过期」的原因（终端不支持见下，其余作废原因显示「已作废」）。 */
export const MIRROR_VOID_REASON_TIMEOUT = "card_timeout";
/** 终端前端回了 `frontend_unsupported` 标记时宿主写的作废原因，显示为「终端不支持」。 */
export const MIRROR_VOID_REASON_FRONTEND_UNSUPPORTED = "frontend_unsupported";

export const MIRROR_STATE_TONE: Readonly<Record<MirrorState, StatusTagTone>> = {
  pending: "wait",
  approved: "ok",
  rejected: "off",
  answered: "ok",
  saved: "ok",
  expired: "off",
  unsupported: "off",
  void: "off",
};

const Q = "masterSlave.question";
/** 状态标签：能沿用的沿用对话卡片上的现有文案。待处理按卡类另取（见 mirrorModel）。 */
export const MIRROR_STATE_I18N: Readonly<Record<Exclude<MirrorState, "pending">, string>> = {
  approved: `${Q}.mirror.state.approved`,
  rejected: "tool.status.denied",
  answered: "question.answered",
  saved: "tool.status.saved",
  expired: `${Q}.mirror.state.expired`,
  unsupported: `${Q}.mirror.state.unsupported`,
  void: `${Q}.state.void`,
};
export const MIRROR_PENDING_CONFIRM_I18N = "tool.status.pending";
/** 用户 11-17 定：等待中一律叫「待确认」，与卡片状态表同一个键。 */
export const MIRROR_PENDING_CARD_I18N = "decision.status.waiting";
export const MIRROR_OUTCOME_I18N_PREFIX = `${Q}.mirror.outcome.`;
export const MIRROR_I18N = {
  HANDLE: `${Q}.mirror.action.handle`,
  LOCATE: `${Q}.mirror.action.locate`,
  SOURCE_GONE: `${Q}.card.sourceGone`,
} as const;

/** 非确认卡镜像的 `title` 是卡片的 input_kind：按它取卡片标题文案。 */
export const MIRROR_CARD_TITLE_I18N: Readonly<Record<string, string>> = {
  credential: "question.credential.title",
  secret_env: "question.secretEnv.title",
  secret_env_delete: "question.secretEnv.deleteTitle",
  secret_env_token_grant: "question.tokenGrant.title",
  secret_env_remote_grant: "question.remoteGrant.title",
  share_confirm: `${Q}.mirror.title.share`,
  login_state: `${Q}.mirror.title.loginState`,
  task_action_confirm: `${Q}.mirror.title.taskAction`,
  task_dispatch_confirm: `${Q}.mirror.title.taskDispatch`,
  /** 与对话里的接入卡（`AskPluginActivationCard`）同一个标题键。 */
  plugin_activation: "question.pluginActivation.title",
};

/** 确认卡镜像的 `title` 是工具名：与 `ToolPermissionCard` 的标题选择同口径。 */
export const MIRROR_CONFIRM_TITLE_I18N: Readonly<Record<string, string>> = {
  text_file: "permission.fileEdit",
  office: "permission.fileEdit",
  file_create: "permission.fileEdit",
  file_modify: "permission.fileEdit",
  office_pptx: "permission.fileEdit",
  office_docx: "permission.fileEdit",
  skill: "permission.skill",
  skill_install: "permission.skill",
  shell_execute: "permission.shell",
  terminal: "permission.shell",
  conversation: "permission.conversationCreate",
  /** 以下与对话里同类卡的标题同键（`approvalDecisionKinds`）：定时登记卡、安装审批卡（按 subject）。 */
  schedule_create: "thread_schedule.confirm.title",
  mcp_install: "abilityInstall.title.mcp",
  cli_install: "abilityInstall.title.cli",
  /** 规则提案、记忆、知识库：与对话里同类卡的动作词标题同键（12-01 起不再落到「工具确认」）。 */
  rule_proposal: "permission.outcome.ruleProposal",
  memory: "permission.outcome.memory",
  knowledge: "permission.outcome.knowledge",
};
export const MIRROR_CONFIRM_TITLE_FALLBACK_I18N = "permission.generic";

/** 镜像行「摘要 · 卡片标题」的分隔。 */
export const MIRROR_TEXT_SEPARATOR = " · ";

/** 对话里承载卡片的段类型与 metadata 字段。 */
export const MIRROR_SEG = {
  PERMISSION: "tool_permission",
  ASK: "ask_question",
  TOOL_CALL: "tool_call",
} as const;
export const MIRROR_META = {
  APPROVAL_ID: "approvalId",
  QUESTION_ID: "questionId",
  STATUS: "status",
} as const;
/** 确认卡批准后渲染为空，定位时改去同一次调用的工具卡。 */
export const MIRROR_PERMISSION_APPROVED = "approved";
/** 确认卡 approvalId 的格式 `{thread}:{tool}:{call_id}` 的分隔符。 */
export const MIRROR_APPROVAL_ID_SEPARATOR = ":";

/* ---------- 时间线 ---------- */

export const TIMELINE_I18N = {
  TURN: `${Q}.timeline.turn`,
  TURN_LIVE: `${Q}.timeline.turnLive`,
  EARLIER: `${Q}.timeline.noTurn`,
  COUNT: `${Q}.timeline.count`,
} as const;

/* ---------- 批量作答与逐条确认导航 ---------- */

/** 提交后批量条显示汇总的时长，之后恢复成普通批量条。 */
export const QUESTION_BATCH_SUMMARY_MS = 6000;

export const BATCH_I18N = {
  FILLED: `${Q}.batch.filled`,
  PREVIEW: `${Q}.batch.preview`,
  PREVIEW_TARGET: `${Q}.batch.previewTarget`,
  PREVIEW_HANDOFF: `${Q}.batch.previewHandoff`,
  SUBMIT: `${Q}.batch.submit`,
  /** 没有已填时批量条里的灰字提示。 */
  EMPTY_HINT: `${Q}.batch.emptyHint`,
  /** 卡头状态标签左边的「已填」小标记。 */
  FILLED_TAG: `${Q}.batch.filledTag`,
  /** 有没交上的：「已提交 N 条，M 条没提交」，提交按钮同时改成重试。 */
  SUMMARY: `${Q}.batch.summary`,
  /** 全部交上。 */
  SUMMARY_OK: `${Q}.batch.summaryOk`,
  RETRY: `${Q}.batch.retry`,
  HANDED_OFF: `${Q}.batch.handedOff`,
  VOID_BY_SOURCE: `${Q}.batch.voidBySource`,
  VOIDED: `${Q}.batch.voided`,
  CHANGED: `${Q}.batch.changed`,
  YOUR_ANSWER: `${Q}.batch.yourAnswer`,
  FAILED: `${Q}.batch.failed`,
} as const;
/** `void_by` 为提问方自己撤回（Agent 作废）时的取值。 */
export const QUESTION_VOID_BY_SOURCE = "source";
/** 预览里多个转交编号之间的分隔。 */
export const BATCH_NOS_SEPARATOR = "、";

export const NAV_I18N = {
  TITLE: `${Q}.nav.title`,
  PREV: `${Q}.nav.prev`,
  NEXT: `${Q}.nav.next`,
  POSITION: `${Q}.nav.position`,
} as const;
