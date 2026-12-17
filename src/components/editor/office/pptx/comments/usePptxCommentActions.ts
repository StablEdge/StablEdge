import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { OFFICE_DOC_KIND } from "../../../../../features/office-save/constants";
import { flushOfficeEditing } from "../../../../../features/office-save/flushOfficeEditing";
import {
  describeOfficeSaveError,
  saveOfficeDocument,
  type OfficeSaveResult,
} from "../../../../../features/office-save/officeSaveService";
import type { OfficeSaveOutcome } from "../../../../../features/office-save/useOfficeEditSession";
import { CMD } from "../../../../../platform/commands";
import { ERROR_CODE } from "../../../../../platform/errorCodes";
import { invokeCmd, isErrorCode } from "../../../../../platform/invoke";
import { parsePptxFromDataUrl, type PptxModel } from "../model/pptxModel";
import { PPTX_COMMENT_NOTICE_MS } from "./pptxCommentConstants";
import {
  PPTX_COMMENT_FAILURE,
  PPTX_COMMENT_REOPEN,
  dataUrlSha256,
  runPptxCommentIntent,
  type PptxCommentDeps,
  type PptxCommentIntent,
  type PptxCommentOutcome,
  type PptxCommentSessionPort,
  type PptxCommentWrite,
  type PptxCommentWriteLabel,
} from "./pptxCommentFlow";

const PPTX_DOC_KIND = "pptx" as const;

/** useOfficeEditSession 的返回值满足它。 */
export interface PptxCommentSessionLike {
  dirty: boolean;
  baseDataUrl: string | null;
  save: () => Promise<OfficeSaveOutcome>;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: PptxModel) => void;
}

export const PPTX_COMMENT_NOTICE_TONE = { SUCCESS: "success", ERROR: "error" } as const;
export interface PptxCommentNotice {
  tone: (typeof PPTX_COMMENT_NOTICE_TONE)[keyof typeof PPTX_COMMENT_NOTICE_TONE];
  text: string;
}

function describeFailure(
  outcome: Extract<PptxCommentOutcome, { ok: false }>,
  t: TFunction<"editor">,
): string {
  switch (outcome.reason) {
    case PPTX_COMMENT_FAILURE.CONFLICT:
      return t("office.pptx.comments.errorConflict");
    case PPTX_COMMENT_FAILURE.VERSION_FAILED:
      return t("office.pptx.comments.errorVersion");
    case PPTX_COMMENT_FAILURE.SAVE_FAILED:
      return t("office.pptx.comments.errorAutoSave", { reason: outcome.detail ?? "" });
    case PPTX_COMMENT_FAILURE.RELOAD_FAILED:
      return t("office.pptx.comments.errorReload");
    case PPTX_COMMENT_FAILURE.CANCELLED:
      return "";
    case PPTX_COMMENT_FAILURE.WRITE_FAILED:
      if (isErrorCode(outcome.error, ERROR_CODE.OFFICE_TARGET_NOT_FOUND)) {
        return t("office.pptx.comments.errorStale");
      }
      if (isErrorCode(outcome.error, ERROR_CODE.OFFICE_OP_UNSUPPORTED)) {
        return t("office.pptx.comments.errorUnsupported");
      }
      return t("office.pptx.comments.errorWrite", {
        reason: describeOfficeSaveError(outcome.error),
      });
  }
}

/**
 * 撤销栈接口（由挂载方用 pptx/history 的 runPptxExclusive / pushPptxWriteHistory 拼好传入）：
 * 整次写入在 exclusive 里跑（与撤销 / 重做共用一把锁），rebase 之后再 push；busy 为对方在写盘。
 */
export interface PptxCommentHistoryPort {
  exclusive: <T>(task: () => Promise<T>) => Promise<{ ran: true; value: T } | { ran: false }>;
  push: (entry: { label: string; before: string; after: string }) => void;
  busy: boolean;
}

function historyLabelOf(label: PptxCommentWriteLabel, t: TFunction<"editor">): string {
  switch (label) {
    case "add":
      return t("office.pptx.comments.historyAdd");
    case "reply":
      return t("office.pptx.comments.historyReply");
    case "edit":
      return t("office.pptx.comments.historyEdit");
    case "resolve":
      return t("office.pptx.comments.historyResolve");
    case PPTX_COMMENT_REOPEN:
      return t("office.pptx.comments.historyReopen");
    case "delete":
      return t("office.pptx.comments.historyDelete");
  }
}

/**
 * 批注操作入口：串行执行（写入中再点不生效），成功提示一会儿自动消失，失败提示留到下次操作。
 * 传了 `history` 时写入与撤销互斥，并把整份写入登记进撤销栈（名称已翻译）。
 */
export function usePptxCommentActions(
  path: string,
  session: PptxCommentSessionLike,
  history?: PptxCommentHistoryPort,
) {
  const { t } = useTranslation("editor");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<PptxCommentNotice | null>(null);
  const busyRef = useRef(false);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const historyRef = useRef(history);
  historyRef.current = history;

  const port = useMemo<PptxCommentSessionPort>(
    () => ({
      flush: flushOfficeEditing,
      isDirty: () => sessionRef.current.dirty,
      baseDataUrl: () => sessionRef.current.baseDataUrl,
      save: () => sessionRef.current.save(),
      noteWritten: (result) => sessionRef.current.noteWritten(result),
      rebase: (dataUrl, parsed) => sessionRef.current.rebase(dataUrl, parsed),
    }),
    [],
  );

  const deps = useMemo<PptxCommentDeps>(
    () => ({
      readDisk: () => invokeCmd(CMD.FS_READ_AS_DATA_URL, { path }),
      versionHashes: async () =>
        (await invokeCmd(CMD.OFFICE_VERSION_LIST_ALL, { path })).map((item) => item.afterHash),
      hash: dataUrlSha256,
      write: (dataUrl, ops, onWritten) =>
        saveOfficeDocument(
          {
            path,
            kind: OFFICE_DOC_KIND.PPTX,
            dataUrl,
            changeSet: { doc_kind: PPTX_DOC_KIND, ops },
          },
          onWritten,
        ),
      parse: parsePptxFromDataUrl,
    }),
    [path],
  );

  useEffect(() => {
    if (notice?.tone !== PPTX_COMMENT_NOTICE_TONE.SUCCESS) return;
    const timer = setTimeout(() => setNotice(null), PPTX_COMMENT_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const run = useCallback(
    async (intent: PptxCommentIntent): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setNotice(null);
      try {
        // 写入在锁里完成（含 rebase），出锁后再入栈；对象装载以免 TS 把闭包赋值收窄成 null。
        const box: { write?: PptxCommentWrite } = {};
        const task = () =>
          runPptxCommentIntent(intent, port, deps, (write) => {
            box.write = write;
          });
        const lock = historyRef.current;
        const ran = lock ? await lock.exclusive(task) : { ran: true as const, value: await task() };
        if (!ran.ran) return false;
        const outcome = ran.value;
        const write = box.write;
        if (write && lock) lock.push({ ...write, label: historyLabelOf(write.label, t) });
        if (outcome.ok) {
          setNotice({
            tone: PPTX_COMMENT_NOTICE_TONE.SUCCESS,
            text: t("office.pptx.comments.written"),
          });
        } else if (outcome.reason !== PPTX_COMMENT_FAILURE.CANCELLED) {
          setNotice({ tone: PPTX_COMMENT_NOTICE_TONE.ERROR, text: describeFailure(outcome, t) });
        }
        return outcome.ok;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [port, deps, t],
  );

  return { busy, notice, run, setNotice };
}

export type PptxCommentEditing = ReturnType<typeof usePptxCommentActions> & { author: string };
