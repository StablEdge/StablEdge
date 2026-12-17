import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { CMD } from "../../../../platform/commands";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { invokeCmd, isErrorCode } from "../../../../platform/invoke";
import { OFFICE_DOC_KIND } from "../../../office-save/constants";
import { flushOfficeEditing } from "../../../office-save/flushOfficeEditing";
import {
  describeOfficeSaveError,
  saveOfficeDocument,
  type OfficeSaveResult,
} from "../../../office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import { DOCX_DOC_KIND, DOCX_REVIEW_NOTICE_MS } from "../../constants";
import { DOCX_HISTORY_ENTRY, pushDocxHistory } from "../../history/docxHistoryStore";
import type { DocxModel } from "../../model/docxModel";
import {
  DOCX_REVIEW_FAILURE,
  dataUrlSha256,
  runDocxReviewIntent,
  type DocxReviewDeps,
  type DocxReviewIntent,
  type DocxReviewOutcome,
  type DocxReviewSessionPort,
} from "./docxReviewActions";

/** 编辑会话里立即写入流程要用到的部分（useOfficeEditSession 的返回值满足它）。 */
export interface DocxReviewSessionLike {
  dirty: boolean;
  baseDataUrl: string | null;
  original: DocxModel | null;
  save: () => Promise<OfficeSaveOutcome>;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: DocxModel) => void;
}

export const DOCX_REVIEW_NOTICE_TONE = { SUCCESS: "success", ERROR: "error" } as const;
export type DocxReviewNoticeTone =
  (typeof DOCX_REVIEW_NOTICE_TONE)[keyof typeof DOCX_REVIEW_NOTICE_TONE];
export interface DocxReviewNotice {
  tone: DocxReviewNoticeTone;
  text: string;
}

/** 互斥任务的结果：notice 为 null 表示不提示（如只改本地文字的撤销）。 */
export interface DocxExclusiveResult {
  ok: boolean;
  notice: DocxReviewNotice | null;
}

/** 写入失败的错误 → 文案：修订对不上 / 写后自检不过单独说明，其余沿用保存的错误文案。 */
export function describeWriteError(error: unknown, t: TFunction<"editor">): string {
  if (isErrorCode(error, ERROR_CODE.OFFICE_REVISION_MISMATCH)) {
    return t("office.docx.review.errorStale");
  }
  if (isErrorCode(error, ERROR_CODE.OFFICE_WRITE_VALIDATION_FAILED)) {
    return t("office.docx.review.errorValidation");
  }
  return t("office.docx.review.errorWrite", { reason: describeOfficeSaveError(error) });
}

export function describeDocxReviewFailure(
  outcome: Extract<DocxReviewOutcome, { ok: false }>,
  t: TFunction<"editor">,
): string {
  switch (outcome.reason) {
    case DOCX_REVIEW_FAILURE.CONFLICT:
      return t("office.docx.review.errorConflict");
    case DOCX_REVIEW_FAILURE.VERSION_FAILED:
      return t("office.docx.review.errorVersion");
    case DOCX_REVIEW_FAILURE.SAVE_FAILED:
      return t("office.docx.review.errorAutoSave", { reason: outcome.detail ?? "" });
    case DOCX_REVIEW_FAILURE.NOT_FOUND:
      return t("office.docx.review.errorStale");
    case DOCX_REVIEW_FAILURE.RELOAD_FAILED:
      return t("office.docx.review.errorReload");
    case DOCX_REVIEW_FAILURE.WRITE_FAILED:
      return describeWriteError(outcome.error, t);
  }
}

/**
 * 接受 / 拒绝、批注操作的入口：串行执行（写入中再点不生效），结果放进 notice 供工具栏显示。
 * 成功提示「已写入文件，可在版本记录中恢复」，一段时间后自动消失；失败提示一直留到下次操作。
 * 每次写入都进撤销栈；`exclusive` 供撤销 / 重做共用同一把锁，连按也不会并发写盘。
 */
export function useDocxReviewActions(
  path: string,
  session: DocxReviewSessionLike,
  inspect: DocxReviewDeps["inspect"],
) {
  const { t } = useTranslation("editor");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<DocxReviewNotice | null>(null);
  const busyRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const inspectRef = useRef(inspect);
  inspectRef.current = inspect;

  const port = useMemo<DocxReviewSessionPort>(
    () => ({
      flush: flushOfficeEditing,
      isDirty: () => sessionRef.current.dirty,
      baseDataUrl: () => sessionRef.current.baseDataUrl,
      original: () => sessionRef.current.original,
      save: () => sessionRef.current.save(),
      noteWritten: (result) => sessionRef.current.noteWritten(result),
      rebase: (dataUrl, parsed) => sessionRef.current.rebase(dataUrl, parsed),
    }),
    [],
  );

  const deps = useMemo<DocxReviewDeps>(
    () => ({
      readDisk: () => invokeCmd(CMD.FS_READ_AS_DATA_URL, { path }),
      versionHashes: async () =>
        (await invokeCmd(CMD.OFFICE_VERSION_LIST_ALL, { path })).map((item) => item.afterHash),
      hash: dataUrlSha256,
      write: (dataUrl, ops, onWritten) =>
        saveOfficeDocument(
          {
            path,
            kind: OFFICE_DOC_KIND.DOCX,
            dataUrl,
            changeSet: { doc_kind: DOCX_DOC_KIND, ops },
          },
          onWritten,
        ),
      inspect: (dataUrl, hint) => inspectRef.current(dataUrl, hint),
    }),
    [path],
  );

  useEffect(() => {
    if (notice?.tone !== DOCX_REVIEW_NOTICE_TONE.SUCCESS) return;
    const timer = setTimeout(() => setNotice(null), DOCX_REVIEW_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const exclusive = useCallback(
    async (task: () => Promise<DocxExclusiveResult>): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setNotice(null);
      try {
        const { ok, notice: next } = await task();
        setNotice(next);
        return ok;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [],
  );

  const run = useCallback(
    (intent: DocxReviewIntent): Promise<boolean> =>
      exclusive(async () => {
        const outcome = await runDocxReviewIntent(intent, port, deps, (write) =>
          pushDocxHistory(path, { kind: DOCX_HISTORY_ENTRY.WRITE, ...write }),
        );
        return {
          ok: outcome.ok,
          notice: outcome.ok
            ? { tone: DOCX_REVIEW_NOTICE_TONE.SUCCESS, text: t("office.docx.review.writtenNotice") }
            : { tone: DOCX_REVIEW_NOTICE_TONE.ERROR, text: describeDocxReviewFailure(outcome, t) },
        };
      }),
    [exclusive, port, deps, path, t],
  );

  return { busy, notice, run, exclusive, deps, setNotice };
}
