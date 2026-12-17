/** pptxHistoryNoticeOf：一步的结果 → 给用户看的提示（哪些要说、哪些不说）。 */
import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import {
  OFFICE_SAVE_CONFLICT_REASON,
  OfficeSaveConflictError,
} from "../../../../../features/office-save/officeSaveConflict";
import { PPTX_HISTORY_FAILURE, type PptxHistoryFailure } from "../history/pptxHistory";
import { PPTX_HISTORY_NOTICE_TONE, pptxHistoryNoticeOf } from "../history/pptxHistoryDeps";
import { PPTX_HISTORY_DIRECTION } from "../history/pptxHistoryStore";

const { UNDO, REDO } = PPTX_HISTORY_DIRECTION;
/** 假翻译：原样返回键名。 */
const t = ((key: string) => key) as unknown as TFunction<"editor">;
const failed = (reason: PptxHistoryFailure, error?: unknown) =>
  pptxHistoryNoticeOf({ ok: false, reason, error }, UNDO, t);

describe("pptxHistoryNoticeOf", () => {
  it("只换 model、没写盘的步不提示", () => {
    expect(pptxHistoryNoticeOf({ ok: true, wrote: false, slideIndex: 0 }, UNDO, t)).toBeNull();
  });

  it("写回成功：撤销、重做各一句，按成功显示", () => {
    expect(pptxHistoryNoticeOf({ ok: true, wrote: true, slideIndex: null }, UNDO, t)).toEqual({
      tone: PPTX_HISTORY_NOTICE_TONE.SUCCESS,
      text: "office.docx.history.undoneNotice",
    });
    expect(pptxHistoryNoticeOf({ ok: true, wrote: true, slideIndex: 0 }, REDO, t)).toEqual({
      tone: PPTX_HISTORY_NOTICE_TONE.SUCCESS,
      text: "office.docx.history.redoneNotice",
    });
  });

  it("栈空不提示", () => {
    expect(failed(PPTX_HISTORY_FAILURE.EMPTY)).toBeNull();
  });

  it.each([
    [PPTX_HISTORY_FAILURE.CONFLICT, "office.docx.history.errorConflict"],
    [PPTX_HISTORY_FAILURE.STALE, "office.docx.history.errorStale"],
    [PPTX_HISTORY_FAILURE.MISMATCH, "office.docx.history.errorMismatch"],
    [PPTX_HISTORY_FAILURE.RELOAD_FAILED, "office.docx.history.errorReload"],
    [PPTX_HISTORY_FAILURE.WRITE_FAILED, "office.docx.review.errorWrite"],
  ])("失败 %s：按错误显示对应的话", (reason, key) => {
    expect(failed(reason, new Error("disk full"))).toEqual({
      tone: PPTX_HISTORY_NOTICE_TONE.ERROR,
      text: key,
    });
  });

  it("用户在保存冲突弹窗里选了取消或载入新版本：不再提示一遍", () => {
    for (const reason of Object.values(OFFICE_SAVE_CONFLICT_REASON)) {
      const error = new OfficeSaveConflictError(reason, "D:/demo/deck.pptx");
      expect(failed(PPTX_HISTORY_FAILURE.WRITE_FAILED, error)).toBeNull();
    }
  });
});
