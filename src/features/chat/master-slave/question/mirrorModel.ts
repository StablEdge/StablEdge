/**
 * 卡片只读镜像的纯推导：按 `card_kind`、`answer_option`、`void_reason` 得出结局、状态标签、
 * 色调、卡片标题、图标类别与摘要。组件只负责翻译与渲染。
 */
import type { StatusTagTone } from "../../../../shared/ui/statusDot";
import {
  isMirrorQuestion,
  THREAD_QUESTION_CARD_KIND,
  type KnownThreadQuestion,
  type ThreadQuestion,
} from "./questionApi";
import { QUESTION_STATUS } from "./constants";
import {
  MIRROR_CARD_TITLE_I18N,
  MIRROR_CONFIRM_TITLE_FALLBACK_I18N,
  MIRROR_CONFIRM_TITLE_I18N,
  MIRROR_OUTCOME_I18N_PREFIX,
  MIRROR_OUTCOMES,
  MIRROR_PENDING_CARD_I18N,
  MIRROR_PENDING_CONFIRM_I18N,
  MIRROR_STATE,
  MIRROR_STATE_I18N,
  MIRROR_STATE_TONE,
  MIRROR_VOID_REASON_FRONTEND_UNSUPPORTED,
  MIRROR_VOID_REASON_TIMEOUT,
  type MirrorState,
} from "./mirrorConstants";

export { isMirrorQuestion };

type MirrorFields = Pick<
  ThreadQuestion,
  "card_kind" | "source_kind" | "status" | "answer_option" | "void_reason" | "title"
>;

/** 确认卡镜像（审批 / 安全确认）：带 confirm 类别，或来源是 agent_confirm。 */
export function isConfirmMirror(question: Pick<ThreadQuestion, "card_kind" | "source_kind">) {
  return (
    question.card_kind === THREAD_QUESTION_CARD_KIND.CONFIRM ||
    (question.card_kind === null && isMirrorQuestion(question))
  );
}

/**
 * 镜像结局：待处理 / 宿主写在 answer_option 的结局 / 超时为「已过期」/ 终端画不出为「终端不支持」/
 * 其余作废。
 */
export function mirrorState(question: MirrorFields): MirrorState {
  if (question.status === QUESTION_STATUS.PENDING) return MIRROR_STATE.PENDING;
  if (question.status === QUESTION_STATUS.VOID) {
    if (question.void_reason === MIRROR_VOID_REASON_TIMEOUT) return MIRROR_STATE.EXPIRED;
    if (question.void_reason === MIRROR_VOID_REASON_FRONTEND_UNSUPPORTED) {
      return MIRROR_STATE.UNSUPPORTED;
    }
    return MIRROR_STATE.VOID;
  }
  const outcome = MIRROR_OUTCOMES.find((value) => value === question.answer_option);
  return outcome ?? MIRROR_STATE.ANSWERED;
}

export function mirrorTone(state: MirrorState): StatusTagTone {
  return MIRROR_STATE_TONE[state];
}

/** 状态标签的文案键：待处理时确认卡用「待确认」，其余卡用「等待回答」。 */
export function mirrorStateKey(question: MirrorFields, state = mirrorState(question)): string {
  if (state === MIRROR_STATE.PENDING) {
    return isConfirmMirror(question) ? MIRROR_PENDING_CONFIRM_I18N : MIRROR_PENDING_CARD_I18N;
  }
  return MIRROR_STATE_I18N[state];
}

/** 结局说明（行的悬停提示与导航条用）。 */
export function mirrorOutcomeKey(state: MirrorState): string {
  return `${MIRROR_OUTCOME_I18N_PREFIX}${state}`;
}

/** 卡类别缺省标题：input_kind 不认识时按 card_kind 取。 */
const CARD_KIND_TITLE_FALLBACK: Readonly<Record<string, string>> = {
  [THREAD_QUESTION_CARD_KIND.CREDENTIAL]: MIRROR_CARD_TITLE_I18N.credential,
  [THREAD_QUESTION_CARD_KIND.SECRET_ENV]: MIRROR_CARD_TITLE_I18N.secret_env,
  [THREAD_QUESTION_CARD_KIND.LOGIN_STATE]: MIRROR_CARD_TITLE_I18N.login_state,
  [THREAD_QUESTION_CARD_KIND.SHARE]: MIRROR_CARD_TITLE_I18N.share_confirm,
  [THREAD_QUESTION_CARD_KIND.PLUGIN_ACTIVATION]: MIRROR_CARD_TITLE_I18N.plugin_activation,
};

/**
 * 卡片标题文案键：确认卡的 title 是工具名（与 `ToolPermissionCard` 同口径），其余卡的 title
 * 是 input_kind。
 */
export function mirrorTitleKey(question: MirrorFields): string {
  if (isConfirmMirror(question)) {
    return MIRROR_CONFIRM_TITLE_I18N[question.title] ?? MIRROR_CONFIRM_TITLE_FALLBACK_I18N;
  }
  return (
    MIRROR_CARD_TITLE_I18N[question.title] ??
    CARD_KIND_TITLE_FALLBACK[question.card_kind ?? ""] ??
    MIRROR_CONFIRM_TITLE_FALLBACK_I18N
  );
}

export type MirrorIcon =
  | { kind: "tool"; toolName: string }
  | { kind: "key" }
  | { kind: "plugin" }
  | { kind: "ask" };

/**
 * 类型图标：确认卡按工具名取工具图标，账号与密钥用钥匙，插件接入卡用拼图（与对话里的接入卡同图标），
 * 登录态与分享用提问图标。
 */
export function mirrorIcon(question: MirrorFields): MirrorIcon {
  if (isConfirmMirror(question)) return { kind: "tool", toolName: question.title };
  const kind = question.card_kind;
  if (kind === THREAD_QUESTION_CARD_KIND.PLUGIN_ACTIVATION) return { kind: "plugin" };
  if (
    kind === THREAD_QUESTION_CARD_KIND.CREDENTIAL ||
    kind === THREAD_QUESTION_CARD_KIND.SECRET_ENV
  ) {
    return { kind: "key" };
  }
  return { kind: "ask" };
}

/** 摘要：入表时 sidecar 按白名单写进 `source_excerpt`；镜像的 body 恒为空。 */
export function mirrorSummary(question: Pick<ThreadQuestion, "source_excerpt">): string {
  return (question.source_excerpt ?? "").trim();
}

const NAV_CARD_KINDS: readonly string[] = [
  THREAD_QUESTION_CARD_KIND.CONFIRM,
  THREAD_QUESTION_CARD_KIND.CREDENTIAL,
  THREAD_QUESTION_CARD_KIND.SECRET_ENV,
];

/** 逐条确认导航条列的卡：待处理的确认卡与账号 / 密钥卡。 */
export function isNavMirror(question: KnownThreadQuestion): boolean {
  if (question.status !== QUESTION_STATUS.PENDING || !isMirrorQuestion(question)) return false;
  return isConfirmMirror(question) || NAV_CARD_KINDS.includes(question.card_kind ?? "");
}
