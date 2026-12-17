import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { flushOfficeEditing } from "../../office-save/flushOfficeEditing";
import type { DocxModel } from "../model/docxModel";
import type { DocxReviewDeps } from "../ui/review/docxReviewActions";
import {
  DOCX_REVIEW_NOTICE_TONE,
  describeWriteError,
  type DocxExclusiveResult,
  type DocxReviewSessionLike,
} from "../ui/review/useDocxReviewActions";
import {
  DOCX_HISTORY_FAILURE,
  runDocxHistoryStep,
  type DocxHistoryOutcome,
  type DocxHistoryPort,
} from "./docxHistory";
import { historyInputOf, historyShortcutOf } from "./docxHistoryKeys";
import {
  DOCX_HISTORY_DIRECTION,
  DOCX_HISTORY_ENTRY,
  getDocxHistory,
  noteDocxHistoryDirty,
  pushDocxHistory,
  subscribeDocxHistory,
  type DocxHistoryDirection,
} from "./docxHistoryStore";

/** 撤销栈要用到的编辑会话部分（useOfficeEditSession 的返回值满足它）。 */
export interface DocxHistorySessionLike extends DocxReviewSessionLike {
  model: DocxModel | null;
  saving: boolean;
  setModel: Dispatch<SetStateAction<DocxModel | null>>;
}

/** 与接受 / 拒绝共用的互斥执行与读写依赖（useDocxReviewActions 提供）。 */
export interface DocxHistoryRunner {
  exclusive: (task: () => Promise<DocxExclusiveResult>) => Promise<boolean>;
  deps: DocxReviewDeps;
}

function noticeOf(
  outcome: DocxHistoryOutcome,
  direction: DocxHistoryDirection,
  t: TFunction<"editor">,
): DocxExclusiveResult {
  if (outcome.ok) {
    if (!outcome.wrote) return { ok: true, notice: null };
    const key =
      direction === DOCX_HISTORY_DIRECTION.UNDO
        ? "office.docx.history.undoneNotice"
        : "office.docx.history.redoneNotice";
    return { ok: true, notice: { tone: DOCX_REVIEW_NOTICE_TONE.SUCCESS, text: t(key) } };
  }
  const error = (text: string): DocxExclusiveResult => ({
    ok: false,
    notice: { tone: DOCX_REVIEW_NOTICE_TONE.ERROR, text },
  });
  switch (outcome.reason) {
    case DOCX_HISTORY_FAILURE.EMPTY:
      return { ok: false, notice: null };
    case DOCX_HISTORY_FAILURE.CONFLICT:
      return error(t("office.docx.history.errorConflict"));
    case DOCX_HISTORY_FAILURE.STALE:
      return error(t("office.docx.history.errorStale"));
    case DOCX_HISTORY_FAILURE.MISMATCH:
      return error(t("office.docx.history.errorMismatch"));
    case DOCX_HISTORY_FAILURE.RELOAD_FAILED:
      return error(t("office.docx.history.errorReload"));
    case DOCX_HISTORY_FAILURE.WRITE_FAILED:
      return error(describeWriteError(outcome.error, t));
  }
}

/**
 * 统一撤销栈的入口：工具栏按钮、编辑器内 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z，
 * 以及可编辑段落里浏览器原生撤销（beforeinput historyUndo / historyRedo）都走这里。
 * 段落文字提交由 recordText 入栈；修订 / 批注写入与保存点由各自的入口入栈。
 */
export function useDocxHistory(
  path: string,
  session: DocxHistorySessionLike,
  runner: DocxHistoryRunner,
) {
  const { t } = useTranslation("editor");
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const runnerRef = useRef(runner);
  runnerRef.current = runner;
  const [root, setRoot] = useState<HTMLElement | null>(null);

  const port = useMemo<DocxHistoryPort>(
    () => ({
      flush: flushOfficeEditing,
      baseDataUrl: () => sessionRef.current.baseDataUrl,
      original: () => sessionRef.current.original,
      model: () => sessionRef.current.model,
      isDirty: () => sessionRef.current.dirty,
      setModel: (model) => sessionRef.current.setModel(model),
      noteWritten: (result) => sessionRef.current.noteWritten(result),
      rebase: (dataUrl, parsed) => sessionRef.current.rebase(dataUrl, parsed),
    }),
    [],
  );

  const state = useSyncExternalStore(subscribeDocxHistory, () => getDocxHistory(path));

  useEffect(() => {
    noteDocxHistoryDirty(path, session.dirty);
  }, [path, session.dirty]);

  const step = useCallback(
    async (direction: DocxHistoryDirection): Promise<boolean> => {
      if (sessionRef.current.saving) return false;
      const { exclusive, deps } = runnerRef.current;
      return exclusive(async () =>
        noticeOf(await runDocxHistoryStep(direction, path, port, deps), direction, t),
      );
    },
    [path, port, t],
  );
  const undo = useCallback(() => step(DOCX_HISTORY_DIRECTION.UNDO), [step]);
  const redo = useCallback(() => step(DOCX_HISTORY_DIRECTION.REDO), [step]);

  /** 段落一次提交入栈（同一份字节基线上的 model 前后快照）。 */
  const recordText = useCallback(
    (before: DocxModel, after: DocxModel) => {
      const base = sessionRef.current.baseDataUrl;
      if (base) pushDocxHistory(path, { kind: DOCX_HISTORY_ENTRY.TEXT, base, before, after });
    },
    [path],
  );

  const onKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const direction = historyShortcutOf(event.nativeEvent);
      if (!direction) return;
      // 拦下浏览器原生撤销：它只认识当前 contentEditable，会和统一撤销栈交错。
      event.preventDefault();
      event.stopPropagation();
      void step(direction);
    },
    [step],
  );

  useEffect(() => {
    if (!root) return;
    const onBeforeInput = (event: InputEvent) => {
      const direction = historyInputOf(event);
      if (!direction) return;
      event.preventDefault();
      void step(direction);
    };
    root.addEventListener("beforeinput", onBeforeInput, true);
    return () => root.removeEventListener("beforeinput", onBeforeInput, true);
  }, [root, step]);

  return {
    canUndo: state.undo.length > 0,
    canRedo: state.redo.length > 0,
    undo,
    redo,
    recordText,
    onKeyDownCapture,
    /** 挂到编辑器根节点：拦截原生撤销的 beforeinput。 */
    rootRef: setRoot,
  };
}
