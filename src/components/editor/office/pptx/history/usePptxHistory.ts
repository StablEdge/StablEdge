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
import { useTranslation } from "react-i18next";

import { leaveEditingToPagingRoot } from "../../../../../features/editor/doc-key-paging";
import {
  captureOfficeFocus,
  focusOfficeEditorHome,
  officeEditorOf,
  restoreOfficeFocus,
  type OfficeFocusAnchor,
} from "../../../../../features/office-save/officeEditorFocus";
import type { OfficeSaveResult } from "../../../../../features/office-save/officeSaveService";
import { buildPptxChangeSet } from "../editing/pptxChangeSet";
import type { PptxModel } from "../model/pptxModel";
import { canStepPptxHistory, runPptxHistoryStep, type PptxHistoryPort } from "./pptxHistory";
import {
  PPTX_HISTORY_NOTICE_MS,
  PPTX_HISTORY_NOTICE_TONE,
  createPptxHistoryDeps,
  pptxHistoryNoticeOf,
  type PptxHistoryNotice,
} from "./pptxHistoryDeps";
import { pptxHistoryInputOf, pptxHistoryShortcutOf } from "./pptxHistoryKeys";
import { usePptxHistoryKeyFallback } from "./usePptxHistoryKeyFallback";
import {
  PPTX_HISTORY_DIRECTION,
  PPTX_HISTORY_ENTRY,
  getPptxHistory,
  isPptxHistoryBusy,
  notePptxHistoryDirty,
  pushPptxHistory,
  runPptxExclusive,
  subscribePptxHistory,
  type PptxHistoryDirection,
} from "./pptxHistoryStore";

const EDITABLE_SELECTOR = '[contenteditable="true"]';

/** 撤销栈要用到的编辑会话部分（useOfficeEditSession 的返回值满足它）。 */
export interface PptxHistorySessionLike {
  model: PptxModel | null;
  baseDataUrl: string | null;
  dirty: boolean;
  saving: boolean;
  setModel: Dispatch<SetStateAction<PptxModel | null>>;
  noteWritten: (result: OfficeSaveResult) => void;
  rebase: (dataUrl: string, parsed?: PptxModel) => void;
}

/** 工具栏按钮用到的部分。 */
export interface PptxHistoryControls {
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
}

/**
 * PPT 撤销栈的入口：工具栏按钮、编辑器内 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z，以及可编辑文字里
 * 浏览器原生撤销（beforeinput historyUndo / historyRedo）都走这里。
 * 改 model 一律经 `edit`，它负责把这次改动记成一步。
 * 撤销 / 重做到保存、批注这类写过盘的步时会把文件写回去，结果经 `notice` 告诉用户。
 *
 * @param onReveal 撤销 / 重做了某一页上的改动，要翻到那一页。
 */
export function usePptxHistory(
  path: string,
  session: PptxHistorySessionLike,
  onReveal: (slideIndex: number) => void,
) {
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const revealRef = useRef(onReveal);
  revealRef.current = onReveal;
  // 最新的 model：同一轮事件里连着两次改动（失焦提交后紧接着撤销）时，后一次要读到前一次的结果。
  const modelRef = useRef(session.model);
  modelRef.current = session.model;
  // 字节基线同理：写回文件换了基线后，紧接着的下一步要读到新的。
  const baseRef = useRef(session.baseDataUrl);
  baseRef.current = session.baseDataUrl;
  const { t } = useTranslation("editor");
  const [notice, setNotice] = useState<PptxHistoryNotice | null>(null);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const rootElRef = useRef(root);
  rootElRef.current = root;
  const [epoch, setEpoch] = useState(0);

  const state = useSyncExternalStore(subscribePptxHistory, () => getPptxHistory(path));
  const busy = useSyncExternalStore(subscribePptxHistory, () => isPptxHistoryBusy(path));

  useEffect(() => {
    notePptxHistoryDirty(path, session.dirty);
  }, [path, session.dirty]);

  const setModel = useCallback((model: PptxModel) => {
    modelRef.current = model;
    sessionRef.current.setModel(model);
  }, []);

  const deps = useMemo(() => createPptxHistoryDeps(path), [path]);
  const port = useMemo<PptxHistoryPort>(
    () => ({
      baseDataUrl: () => baseRef.current,
      model: () => modelRef.current,
      isDirty: () => sessionRef.current.dirty,
      setModel,
      noteWritten: (result) => sessionRef.current.noteWritten(result),
      rebase: (dataUrl, parsed) => {
        baseRef.current = dataUrl;
        if (parsed) modelRef.current = parsed;
        sessionRef.current.rebase(dataUrl, parsed);
      },
    }),
    [setModel],
  );

  // 写回成功的提示过一会儿自动消失；失败的留到下一步或手动关掉。
  useEffect(() => {
    if (notice?.tone !== PPTX_HISTORY_NOTICE_TONE.SUCCESS) return;
    const timer = setTimeout(() => setNotice(null), PPTX_HISTORY_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  const dismissNotice = useCallback(() => setNotice(null), []);

  // 撤销 / 重做按钮点到变灰（没有可撤的了，或写盘期间被禁用）会把焦点丢到页面上：
  // 等这一步的重渲染落到 DOM 之后再检查，悬空就还给画布。
  const focusAfterStepRef = useRef<OfficeFocusAnchor | null>(null);
  const [focusCheck, setFocusCheck] = useState(0);
  useEffect(() => {
    const anchor = focusAfterStepRef.current;
    focusAfterStepRef.current = null;
    restoreOfficeFocus(anchor);
  }, [focusCheck]);

  /**
   * 改 model 并记一步。内容没变（比如只是点了一下文字又离开）不记。
   * mergeKey：连续的同类改动（拖取色器）并成一步。
   */
  const edit = useCallback(
    (slideIndex: number, change: (model: PptxModel) => PptxModel, mergeKey?: string) => {
      const before = modelRef.current;
      if (!before) return;
      const after = change(before);
      if (after === before) return;
      setModel(after);
      const base = baseRef.current;
      if (!base || buildPptxChangeSet(before, after).ops.length === 0) return;
      pushPptxHistory(path, {
        kind: PPTX_HISTORY_ENTRY.EDIT,
        base,
        before,
        after,
        slideIndex,
        ...(mergeKey ? { mergeKey, at: Date.now() } : {}),
      });
    },
    [path, setModel],
  );

  const step = useCallback(
    async (direction: PptxHistoryDirection): Promise<boolean> => {
      if (sessionRef.current.saving) return false;
      const run = async (): Promise<boolean> => {
        // 正在打字的文字先失焦提交（记成一步），焦点交回画布，接着按 Ctrl+Z / Ctrl+Y 还能继续。
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.matches(EDITABLE_SELECTOR)) {
          if (rootElRef.current?.contains(active)) leaveEditingToPagingRoot(active);
        }
        const outcome = await runPptxHistoryStep(direction, path, port, deps);
        setNotice(pptxHistoryNoticeOf(outcome, direction, t));
        if (!outcome.ok) return false;
        setEpoch((value) => value + 1);
        if (outcome.slideIndex !== null) revealRef.current(outcome.slideIndex);
        return true;
      };
      const focus = captureOfficeFocus();
      const result = await runPptxExclusive(path, run);
      if (focus) {
        focusAfterStepRef.current = focus;
        setFocusCheck((value) => value + 1);
      }
      return result.ran && result.value;
    },
    [path, port, deps, t],
  );
  const undo = useCallback(() => step(PPTX_HISTORY_DIRECTION.UNDO), [step]);
  const redo = useCallback(() => step(PPTX_HISTORY_DIRECTION.REDO), [step]);

  const onKeyDownCapture = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const direction = pptxHistoryShortcutOf(event.nativeEvent);
      if (!direction) return;
      // 拦下浏览器原生撤销：它只认识当前这段可编辑文字，会和统一撤销栈交错。
      event.preventDefault();
      event.stopPropagation();
      void step(direction);
    },
    [step],
  );

  useEffect(() => {
    if (!root) return;
    const onBeforeInput = (event: InputEvent) => {
      const direction = pptxHistoryInputOf(event);
      if (!direction) return;
      event.preventDefault();
      void step(direction);
    };
    root.addEventListener("beforeinput", onBeforeInput, true);
    return () => root.removeEventListener("beforeinput", onBeforeInput, true);
  }, [root, step]);

  // 焦点落在页面上时（点了工具栏空白处等）快捷键仍然归本编辑器；
  // 顺手把焦点放回画布，之后翻页、保存这些按键也收得到。
  usePptxHistoryKeyFallback(root, (direction) => {
    focusOfficeEditorHome(officeEditorOf(root));
    void step(direction);
  });

  return {
    canUndo: canStepPptxHistory(state, PPTX_HISTORY_DIRECTION.UNDO),
    canRedo: canStepPptxHistory(state, PPTX_HISTORY_DIRECTION.REDO),
    busy,
    undo,
    redo,
    edit,
    /** 写回文件的结果（成功或失败原因）；没有要说的为 null。 */
    notice,
    dismissNotice,
    /** 每撤销 / 重做一步加一：画布据此整页重画（可编辑文字的 DOM 被浏览器改过，要重建）。 */
    epoch,
    onKeyDownCapture,
    /** 挂到编辑器根节点：拦截原生撤销的 beforeinput，也用来判断焦点是否在本编辑器里。 */
    rootRef: setRoot,
  };
}
