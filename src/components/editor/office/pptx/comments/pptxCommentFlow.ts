/**
 * PPT 批注的「立即写入」流程（纯逻辑，依赖注入），步骤与 Word 批注一致（docxReviewActions）：
 *
 * 1. 冲突检查：磁盘内容与编辑器基线不一致 → 中止，不发 op。
 * 2. 版本点：基线不在版本记录里 → 先写一次空 ChangeSet，写入前的状态可在版本记录恢复。
 * 3. 有未保存的文字修改 → 先自动保存；失败则中止。
 * 4. 写入单个批注 op → 按磁盘内容重新解析，界面以磁盘为准。
 */
import type { OfficeOp } from "../../../../../generated/commands";
import {
  dataUrlSha256,
  sameDataUrlBytes,
} from "../../../../../features/office-docx/ui/review/docxReviewActions";
import { isOfficeSaveConflict } from "../../../../../features/office-save/officeSaveConflict";
import type { OfficeSaveResult } from "../../../../../features/office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../../../features/office-save/useOfficeEditSession";
import type { PptxModel } from "../model/pptxModel";
import { PPTX_COMMENT_OP } from "./pptxCommentConstants";

export { dataUrlSha256 };

export const PPTX_COMMENT_FAILURE = {
  CONFLICT: "conflict",
  VERSION_FAILED: "versionFailed",
  SAVE_FAILED: "saveFailed",
  WRITE_FAILED: "writeFailed",
  RELOAD_FAILED: "reloadFailed",
  /**
   * 静默中止：会话 save 返回空 error，或写入批注时弹出保存冲突、用户选了取消 / 载入新版本
   * （OfficeSaveConflictError，磁盘没被批注改动）。
   */
  CANCELLED: "cancelled",
} as const;
export type PptxCommentFailure = (typeof PPTX_COMMENT_FAILURE)[keyof typeof PPTX_COMMENT_FAILURE];

export type PptxCommentIntent =
  | {
      kind: "add";
      slideIndex: number;
      text: string;
      author: string;
      shapeId?: string | null;
      xEmu?: number;
      yEmu?: number;
    }
  | { kind: "reply"; slideIndex: number; parentId: string; text: string; author: string }
  | { kind: "edit"; slideIndex: number; commentId: string; text: string }
  | { kind: "resolve"; slideIndex: number; commentId: string; done: boolean }
  | { kind: "delete"; slideIndex: number; commentId: string };

/** 重新打开（resolve 且 done=false）在撤销栈里单独命名。 */
export const PPTX_COMMENT_REOPEN = "reopen" as const;
export type PptxCommentWriteLabel = PptxCommentIntent["kind"] | typeof PPTX_COMMENT_REOPEN;

/** 一次写入的前后字节（撤销栈据此整份写回）。 */
export interface PptxCommentWrite {
  label: PptxCommentWriteLabel;
  before: string;
  after: string;
}

export type PptxCommentOutcome =
  | { ok: true; checkpointed: boolean }
  | { ok: false; reason: PptxCommentFailure; detail?: string; error?: unknown };

export interface PptxCommentSessionPort {
  flush: () => Promise<void>;
  isDirty: () => boolean;
  baseDataUrl: () => string | null;
  save: () => Promise<OfficeSaveOutcome>;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: PptxModel) => void;
}

export interface PptxCommentDeps {
  readDisk: () => Promise<string>;
  versionHashes: () => Promise<readonly string[]>;
  hash: (dataUrl: string) => Promise<string>;
  write: (
    dataUrl: string,
    ops: OfficeOp[],
    onWritten: (result: OfficeSaveResult) => void,
  ) => Promise<OfficeSaveResult>;
  parse: (dataUrl: string) => Promise<PptxModel>;
}

const fail = (
  reason: PptxCommentFailure,
  error?: unknown,
  detail?: string,
): PptxCommentOutcome => ({
  ok: false,
  reason,
  error,
  detail,
});

/** 写盘失败：保存冲突弹窗里用户已做选择（取消 / 载入新版本），不再另报错。 */
const failWrite = (reason: PptxCommentFailure, error: unknown): PptxCommentOutcome =>
  isOfficeSaveConflict(error) ? fail(PPTX_COMMENT_FAILURE.CANCELLED) : fail(reason, error);

export function pptxCommentOpOf(intent: PptxCommentIntent): OfficeOp {
  const slide_index = intent.slideIndex;
  switch (intent.kind) {
    case "add": {
      const { shapeId, xEmu, yEmu } = intent;
      return {
        kind: PPTX_COMMENT_OP.ADD,
        slide_index,
        author: intent.author,
        text: intent.text,
        ...(shapeId ? { shape_id: shapeId } : {}),
        ...(xEmu != null && yEmu != null
          ? { x_emu: Math.round(xEmu), y_emu: Math.round(yEmu) }
          : {}),
      };
    }
    case "reply":
      return {
        kind: PPTX_COMMENT_OP.REPLY,
        slide_index,
        parent_id: intent.parentId,
        author: intent.author,
        text: intent.text,
      };
    case "edit":
      return {
        kind: PPTX_COMMENT_OP.UPDATE,
        slide_index,
        comment_id: intent.commentId,
        text: intent.text,
      };
    case "resolve":
      return {
        kind: PPTX_COMMENT_OP.SET_DONE,
        slide_index,
        comment_id: intent.commentId,
        done: intent.done,
      };
    case "delete":
      return { kind: PPTX_COMMENT_OP.DELETE, slide_index, comment_id: intent.commentId };
  }
}

async function ensureVersionPoint(
  base: string,
  session: PptxCommentSessionPort,
  deps: PptxCommentDeps,
): Promise<{ base: string; checkpointed: boolean }> {
  const [hash, recorded] = await Promise.all([deps.hash(base), deps.versionHashes()]);
  if (recorded.includes(hash)) return { base, checkpointed: false };
  const point = await deps.write(base, [], session.noteWritten);
  session.rebase(point.dataUrl);
  return { base: point.dataUrl, checkpointed: true };
}

export async function runPptxCommentIntent(
  intent: PptxCommentIntent,
  session: PptxCommentSessionPort,
  deps: PptxCommentDeps,
  onWrite?: (write: PptxCommentWrite) => void,
): Promise<PptxCommentOutcome> {
  await session.flush();
  const initialBase = session.baseDataUrl();
  if (!initialBase) return fail(PPTX_COMMENT_FAILURE.WRITE_FAILED);
  try {
    if (!sameDataUrlBytes(await deps.readDisk(), initialBase)) {
      return fail(PPTX_COMMENT_FAILURE.CONFLICT);
    }
  } catch (error) {
    return fail(PPTX_COMMENT_FAILURE.WRITE_FAILED, error);
  }

  let point: { base: string; checkpointed: boolean };
  try {
    point = await ensureVersionPoint(initialBase, session, deps);
  } catch (error) {
    return failWrite(PPTX_COMMENT_FAILURE.VERSION_FAILED, error);
  }
  let base = point.base;
  if (session.isDirty()) {
    const saved = await session.save();
    if (!saved.ok) {
      return saved.error
        ? fail(PPTX_COMMENT_FAILURE.SAVE_FAILED, undefined, saved.error)
        : fail(PPTX_COMMENT_FAILURE.CANCELLED);
    }
    if (saved.result) base = saved.result.dataUrl;
  }

  let result: OfficeSaveResult;
  try {
    result = await deps.write(base, [pptxCommentOpOf(intent)], session.noteWritten);
  } catch (error) {
    return failWrite(PPTX_COMMENT_FAILURE.WRITE_FAILED, error);
  }
  // 已落盘：重新解析失败也要入栈，否则这一步撤销不了。
  const label = intent.kind === "resolve" && !intent.done ? PPTX_COMMENT_REOPEN : intent.kind;
  onWrite?.({ label, before: base, after: result.dataUrl });
  try {
    session.rebase(result.dataUrl, await deps.parse(result.dataUrl));
  } catch (error) {
    session.rebase(result.dataUrl);
    return fail(PPTX_COMMENT_FAILURE.RELOAD_FAILED, error);
  }
  return { ok: true, checkpointed: point.checkpointed };
}
