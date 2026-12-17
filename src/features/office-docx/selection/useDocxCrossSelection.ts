/**
 * Word 跨段选区（方案甲）：每段仍各自 contentEditable，外面这一层记锚点 / 焦点（DocxPoint），
 * 跨段时用 CSS Highlight 画高亮、焦点交给隐藏接收框（复制、键盘从那里进）。段内选区仍是浏览器原生选区。
 * 本文件：状态、控制口、重画、焦点；拖选见 docxSelectionPointer，键盘见 docxSelectionKeys。
 */
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";

import { toWireId } from "../model/docxIdentity";
import type { DocxModel } from "../model/docxModel";
import {
  buildDocxClipboard,
  selectionPlainPreview,
  writeDocxClipboard,
} from "./docxSelectionClipboard";
import { DOCX_SELECTION_SINK_MAX_CHARS } from "./docxSelectionConstants";
import type { DocxWireIdOf } from "./docxSelectionContext";
import { paragraphCopies } from "./docxSelectionDom";
import { revealPoint } from "./docxSelectionGeometry";
import {
  activeEditingHost,
  type DocxSelectionEnds,
  type DocxSelectionEngine,
  type DocxSelectOptions,
} from "./docxSelectionEngine";
import { handleDocxSelectionKey } from "./docxSelectionKeys";
import { isCollapsedRange, isValidPoint, orderedRange, samePoint } from "./docxSelectionModel";
import { clearDocxSelectionPaint, paintDocxSelection } from "./docxSelectionPaint";
import { selectionPaintRanges } from "./docxSelectionPaintRanges";
import { startPointerSelection } from "./docxSelectionPointer";
import {
  isActiveIn,
  pointError,
  setNativeSelection,
  useDocxSelectionFocusSync,
} from "./docxSelectionSupport";
import {
  DOCX_RANGE_EDIT_ERROR,
  type DocxPoint,
  type DocxSelectionController,
} from "./docxSelectionTypes";

export interface DocxCrossSelectionOptions {
  path: string;
  workspaceRoot: string | null;
  model: DocxModel | null;
  /** 当前基线（磁盘上那份）的 model：对话引用里的段落 id 按它翻成线上 id。 */
  baseModel: DocxModel | null;
  scrollRootRef: RefObject<HTMLElement | null>;
  editorRootRef: RefObject<HTMLElement | null>;
}

export interface DocxCrossSelection {
  controller: DocxSelectionController;
  /** key → 线上 id，段内复制和跨段复制共用；本地未保存的新段为 null。 */
  wireIdOf: DocxWireIdOf;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onMouseDown: (event: MouseEvent<HTMLElement>) => void;
  sink: {
    ref: RefObject<HTMLTextAreaElement | null>;
    text: string;
    onCopy: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  };
}

export function useDocxCrossSelection(options: DocxCrossSelectionOptions): DocxCrossSelection {
  const owner = useId();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const endsRef = useRef<DocxSelectionEnds | null>(null);
  /** 当前是原生选区（单段），不画自建高亮。 */
  const nativeRef = useRef(false);
  const activeRef = useRef(false);
  const sinkRef = useRef<HTMLTextAreaElement | null>(null);
  const listenersRef = useRef(new Set<() => void>());
  const frameRef = useRef(0);
  const [sinkText, setSinkText] = useState("");

  const repaint = useCallback(() => {
    frameRef.current = 0;
    const { model, scrollRootRef } = optionsRef.current;
    const root = scrollRootRef.current;
    const ends = endsRef.current;
    if (!model || !root || !ends || nativeRef.current) {
      clearDocxSelectionPaint(owner);
      return;
    }
    const range = orderedRange(model, ends.anchor, ends.focus);
    if (isCollapsedRange(range)) clearDocxSelectionPaint(owner);
    else paintDocxSelection(owner, selectionPaintRanges(root, model, range), activeRef.current);
  }, [owner]);

  const scheduleRepaint = useCallback(() => {
    if (!frameRef.current) frameRef.current = requestAnimationFrame(repaint);
  }, [repaint]);

  const notify = useCallback(() => {
    listenersRef.current.forEach((listener) => listener());
  }, []);

  const refreshSink = useCallback(() => {
    const { model } = optionsRef.current;
    const ends = endsRef.current;
    setSinkText(
      model && ends && !nativeRef.current
        ? selectionPlainPreview(
            model,
            orderedRange(model, ends.anchor, ends.focus),
            DOCX_SELECTION_SINK_MAX_CHARS,
          )
        : "",
    );
  }, []);

  const engine = useMemo<DocxSelectionEngine>(() => {
    const clear = (refocus: boolean) => {
      const had = endsRef.current !== null;
      if (nativeRef.current) window.getSelection()?.removeAllRanges();
      endsRef.current = null;
      nativeRef.current = false;
      clearDocxSelectionPaint(owner);
      setSinkText("");
      if (refocus) optionsRef.current.editorRootRef.current?.focus({ preventScroll: true });
      if (had) notify();
    };
    const select = (anchor: DocxPoint, focus: DocxPoint, opts: DocxSelectOptions = {}) => {
      const { scrollRootRef, editorRootRef } = optionsRef.current;
      const root = scrollRootRef.current;
      const previous = endsRef.current;
      const single = anchor.paragraphId === focus.paragraphId;
      const host = activeEditingHost();
      const given = opts.nativeCopy?.isConnected ? opts.nativeCopy : null;
      const paragraph =
        opts.native && single && root
          ? (given ??
            (host?.dataset.docxBlockId === anchor.paragraphId
              ? host
              : paragraphCopies(root, anchor.paragraphId)[0]))
          : undefined;
      endsRef.current = { anchor, focus };
      nativeRef.current = !!paragraph;
      if (paragraph) {
        // 别的段落正在编辑：焦点回编辑器根节点，那一段失焦提交（同原来点到别处）。
        if (paragraph !== host) editorRootRef.current?.focus({ preventScroll: true });
        setNativeSelection(paragraph, anchor, focus);
      } else if (opts.focusSink) {
        if (document.activeElement !== sinkRef.current)
          sinkRef.current?.focus({ preventScroll: true });
      }
      activeRef.current = isActiveIn(editorRootRef.current);
      if (opts.reveal && root) revealPoint(root, focus);
      repaint();
      if (!previous || !samePoint(previous.anchor, anchor) || !samePoint(previous.focus, focus)) {
        notify();
      }
    };
    return {
      root: () => optionsRef.current.scrollRootRef.current,
      editorRoot: () => optionsRef.current.editorRootRef.current,
      sink: () => sinkRef.current,
      model: () => optionsRef.current.model,
      current: () => endsRef.current,
      select,
      settle: () => {
        const ends = endsRef.current;
        if (ends && samePoint(ends.anchor, ends.focus)) {
          endsRef.current = null;
          nativeRef.current = false;
          notify();
        }
        refreshSink();
      },
      clear,
    };
  }, [notify, owner, refreshSink, repaint]);

  const controller = useMemo<DocxSelectionController>(
    () => ({
      get: () => {
        const { model } = optionsRef.current;
        const ends = endsRef.current;
        return model && ends ? orderedRange(model, ends.anchor, ends.focus) : null;
      },
      set: (range, opts) => {
        const { model, scrollRootRef } = optionsRef.current;
        if (!model) return DOCX_RANGE_EDIT_ERROR.NOT_READY;
        const error =
          pointError(model, scrollRootRef.current, range.start) ??
          pointError(model, scrollRootRef.current, range.end);
        if (error) return error;
        engine.select(range.start, range.end, { focusSink: opts?.focus, reveal: opts?.reveal });
        refreshSink();
        return null;
      },
      clear: () => engine.clear(false),
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => listenersRef.current.delete(listener);
      },
    }),
    [engine, refreshSink],
  );

  // model 变了（提交、撤销、重载）：端点失效就丢掉选区，否则按新 DOM 重画。
  useEffect(() => {
    const ends = endsRef.current;
    if (!ends) return;
    const model = options.model;
    if (!model || !isValidPoint(model, ends.anchor) || !isValidPoint(model, ends.focus)) {
      engine.clear(false);
      return;
    }
    scheduleRepaint();
    refreshSink();
  }, [engine, options.model, refreshSink, scheduleRepaint]);

  // 重新分页、段落重挂会换掉文本节点：DOM 一变就补画（只在有自建高亮时）。
  useEffect(() => {
    const root = options.scrollRootRef.current;
    if (!root) return;
    const observer = new MutationObserver(() => {
      if (endsRef.current && !nativeRef.current) scheduleRepaint();
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [options.model, options.scrollRootRef, scheduleRepaint]);

  useDocxSelectionFocusSync(options.editorRootRef, activeRef, scheduleRepaint);

  // 换文件、卸载：清掉本编辑器登记的高亮。
  useEffect(() => {
    endsRef.current = null;
    return () => {
      if (frameRef.current) cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      clearDocxSelectionPaint(owner);
    };
  }, [options.path, owner]);

  // 不退回 key：n<k> 交给模型会找不到块，引用两端由 wireBlockRange 向里收。
  const wireIdOf = useCallback<DocxWireIdOf>((key) => {
    const { baseModel } = optionsRef.current;
    return baseModel ? toWireId(baseModel, key) : null;
  }, []);
  const onCopy = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      // 右键菜单的复制已在捕获阶段写好剪贴板，这里不覆盖。
      if (event.isDefaultPrevented()) return;
      const { model, path, workspaceRoot } = optionsRef.current;
      const ends = endsRef.current;
      if (!model || !ends) return;
      event.preventDefault();
      const range = orderedRange(model, ends.anchor, ends.focus);
      writeDocxClipboard(
        event.clipboardData,
        buildDocxClipboard(model, range, { path, workspaceRoot, wireIdOf }),
      );
    },
    [wireIdOf],
  );
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => void handleDocxSelectionKey(event, engine),
    [engine],
  );
  const onMouseDown = useCallback(
    (event: MouseEvent<HTMLElement>) => startPointerSelection(event, engine),
    [engine],
  );

  return {
    controller,
    wireIdOf,
    onKeyDown,
    onMouseDown,
    sink: { ref: sinkRef, text: sinkText, onCopy },
  };
}
