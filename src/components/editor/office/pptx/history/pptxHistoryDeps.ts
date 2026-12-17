/**
 * 撤销 / 重做写盘用到的宿主调用和提示文案（usePptxHistory 用）。
 * 文案和 Word 编辑器共用同一组键（office.docx.history.*），两套撤销栈 0.4.6 合并时一起改名。
 */
import type { TFunction } from "i18next";

import { OFFICE_DOC_KIND } from "../../../../../features/office-save/constants";
import { isOfficeSaveConflict } from "../../../../../features/office-save/officeSaveConflict";
import {
  describeOfficeSaveError,
  saveOfficeDocument,
} from "../../../../../features/office-save/officeSaveService";
import { CMD } from "../../../../../platform/commands";
import { invokeCmd } from "../../../../../platform/invoke";
import { parsePptxFromDataUrl } from "../model/pptxModel";
import { PPTX_HISTORY_FAILURE, type PptxHistoryDeps, type PptxHistoryOutcome } from "./pptxHistory";
import { PPTX_HISTORY_DIRECTION, type PptxHistoryDirection } from "./pptxHistoryStore";

const PPTX_DOC_KIND = "pptx" as const;

/** 写回文件成功的提示停留多久后自动消失；失败的提示留到下一次撤销 / 重做或手动关掉。 */
export const PPTX_HISTORY_NOTICE_MS = 4000;

export const PPTX_HISTORY_NOTICE_TONE = { SUCCESS: "success", ERROR: "error" } as const;
export interface PptxHistoryNotice {
  tone: (typeof PPTX_HISTORY_NOTICE_TONE)[keyof typeof PPTX_HISTORY_NOTICE_TONE];
  text: string;
}

export function createPptxHistoryDeps(path: string): PptxHistoryDeps {
  return {
    readDisk: () => invokeCmd(CMD.FS_READ_AS_DATA_URL, { path }),
    write: (dataUrl, onWritten) =>
      saveOfficeDocument(
        {
          path,
          kind: OFFICE_DOC_KIND.PPTX,
          dataUrl,
          changeSet: { doc_kind: PPTX_DOC_KIND, ops: [] },
        },
        onWritten,
      ),
    parse: parsePptxFromDataUrl,
  };
}

/**
 * 一步的结果 → 要给用户看的提示。只改 model、没写盘的步不提示；栈空不提示；
 * 用户在保存冲突弹窗里自己选了取消或载入新版本的，也不再提示一遍。
 */
export function pptxHistoryNoticeOf(
  outcome: PptxHistoryOutcome,
  direction: PptxHistoryDirection,
  t: TFunction<"editor">,
): PptxHistoryNotice | null {
  if (outcome.ok) {
    if (!outcome.wrote) return null;
    const key =
      direction === PPTX_HISTORY_DIRECTION.UNDO
        ? "office.docx.history.undoneNotice"
        : "office.docx.history.redoneNotice";
    return { tone: PPTX_HISTORY_NOTICE_TONE.SUCCESS, text: t(key) };
  }
  const error = (text: string): PptxHistoryNotice => ({
    tone: PPTX_HISTORY_NOTICE_TONE.ERROR,
    text,
  });
  switch (outcome.reason) {
    case PPTX_HISTORY_FAILURE.EMPTY:
      return null;
    case PPTX_HISTORY_FAILURE.CONFLICT:
      return error(t("office.docx.history.errorConflict"));
    case PPTX_HISTORY_FAILURE.STALE:
      return error(t("office.docx.history.errorStale"));
    case PPTX_HISTORY_FAILURE.MISMATCH:
      return error(t("office.docx.history.errorMismatch"));
    case PPTX_HISTORY_FAILURE.RELOAD_FAILED:
      return error(t("office.docx.history.errorReload"));
    case PPTX_HISTORY_FAILURE.WRITE_FAILED:
      if (isOfficeSaveConflict(outcome.error)) return null;
      return error(
        t("office.docx.review.errorWrite", { reason: describeOfficeSaveError(outcome.error) }),
      );
  }
}
