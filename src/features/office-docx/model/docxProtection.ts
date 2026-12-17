/**
 * 文档编辑保护（Word「限制编辑」，inspect 的 protection）→ 编辑器能做什么。按 Word 的规则：
 * - readOnly / forms：只读（不改正文、不加批注、不接受拒绝修订）。readOnly 的例外区（w:permStart）
 *   和 forms 的窗体域填写本编辑器都不支持，整份只读；
 * - comments：只能做批注操作（加、回复、改、解决、删），正文和修订都不能动；
 * - trackedChanges：能改正文但一律写成修订（修订模式强制打开），批注照常，不能接受 / 拒绝修订；
 * - 不认识的类型按只读处理（宁可多拦，也不让 Word 以后新增的限制被绕过）。
 * 保存时 worker 还有同口径的兜底（docx-protection.mjs，OFFICE_DOC_PROTECTED）。
 */
import type { DocxProtection } from "../../../generated/commands";

/** w:documentProtection 的 w:edit 取值（inspect 原样透传）。 */
export const DOCX_PROTECTION_EDIT = {
  READ_ONLY: "readOnly",
  COMMENTS: "comments",
  TRACKED_CHANGES: "trackedChanges",
  FORMS: "forms",
} as const;

/** 编辑器的保护档位：决定提示文案与放开哪些操作。 */
export const DOCX_EDIT_MODE = {
  FULL: "full",
  READ_ONLY: "readOnly",
  COMMENTS_ONLY: "commentsOnly",
  TRACKED_ONLY: "trackedOnly",
} as const;

export type DocxEditMode = (typeof DOCX_EDIT_MODE)[keyof typeof DOCX_EDIT_MODE];

export interface DocxEditPolicy {
  mode: DocxEditMode;
  /** 能改正文（单段编辑、跨段替换）。 */
  editText: boolean;
  /** 能做批注操作。 */
  comment: boolean;
  /** 能接受 / 拒绝修订。 */
  decideRevisions: boolean;
  /** 正文修改必须写成修订：修订模式强制打开、开关不可关。 */
  forceTracked: boolean;
}

const POLICY_BY_MODE: Readonly<Record<DocxEditMode, DocxEditPolicy>> = {
  [DOCX_EDIT_MODE.FULL]: {
    mode: DOCX_EDIT_MODE.FULL,
    editText: true,
    comment: true,
    decideRevisions: true,
    forceTracked: false,
  },
  [DOCX_EDIT_MODE.READ_ONLY]: {
    mode: DOCX_EDIT_MODE.READ_ONLY,
    editText: false,
    comment: false,
    decideRevisions: false,
    forceTracked: false,
  },
  [DOCX_EDIT_MODE.COMMENTS_ONLY]: {
    mode: DOCX_EDIT_MODE.COMMENTS_ONLY,
    editText: false,
    comment: true,
    decideRevisions: false,
    forceTracked: false,
  },
  [DOCX_EDIT_MODE.TRACKED_ONLY]: {
    mode: DOCX_EDIT_MODE.TRACKED_ONLY,
    editText: true,
    comment: true,
    decideRevisions: false,
    forceTracked: true,
  },
};

/** 没有保护时的策略（全放开）；没有 model 的调用方也用它。 */
export const DOCX_FULL_EDIT_POLICY: DocxEditPolicy = POLICY_BY_MODE[DOCX_EDIT_MODE.FULL];

function modeOf(edit: string): DocxEditMode {
  switch (edit) {
    case DOCX_PROTECTION_EDIT.COMMENTS:
      return DOCX_EDIT_MODE.COMMENTS_ONLY;
    case DOCX_PROTECTION_EDIT.TRACKED_CHANGES:
      return DOCX_EDIT_MODE.TRACKED_ONLY;
    default:
      return DOCX_EDIT_MODE.READ_ONLY;
  }
}

/** inspect 的 protection → 编辑策略；没有保护时全放开。 */
export function docxEditPolicy(protection: DocxProtection | null | undefined): DocxEditPolicy {
  return protection ? POLICY_BY_MODE[modeOf(protection.edit)] : DOCX_FULL_EDIT_POLICY;
}

/** 立即写入操作（审阅工具栏、批注气泡、修订浮层）的种类，与 DocxReviewIntent.kind 同值。 */
const REVISION_DECISION_KINDS: ReadonlySet<string> = new Set([
  "accept",
  "reject",
  "acceptAll",
  "rejectAll",
]);
const COMMENT_KINDS: ReadonlySet<string> = new Set([
  "addComment",
  "reply",
  "resolve",
  "deleteComment",
]);

/** 这类立即写入操作在当前保护下能不能做；没有保护时都放行，有保护时不认识的种类不放行。 */
export function docxIntentAllowed(policy: DocxEditPolicy, kind: string): boolean {
  if (policy.mode === DOCX_EDIT_MODE.FULL) return true;
  if (REVISION_DECISION_KINDS.has(kind)) return policy.decideRevisions;
  if (COMMENT_KINDS.has(kind)) return policy.comment;
  return false;
}
