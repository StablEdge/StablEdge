/**
 * Word 接入选区工具栏：交选区快照（跨段和段内都算）、带引用复制、按标注清单画高亮。
 * 浮条、写备注、引用到对话、新建对话都在 features/editor/selection-toolbar 里。
 */
import { useCallback, useEffect, useId, useRef, useState, type RefObject } from "react";
import {
  EditorAnnotationBatchBar,
  EditorSelectionToolbar,
  useEditorAnnotationSession,
} from "../../editor/selection-toolbar";
import type { AnnotationColor } from "../../editor/markdown-annotations/constants";
import type { DocxModel } from "../model/docxModel";
import { clearDocxAnnotationPaint, paintDocxAnnotations } from "./docxAnnotationPaint";
import {
  buildDocxClipboard,
  copyByCommand,
  type DocxClipboardContext,
} from "./docxSelectionClipboard";
import { isValidPoint } from "./docxSelectionModel";
import { selectionPaintRanges } from "./docxSelectionPaintRanges";
import {
  readDocxSelectionSnapshot,
  sameDocxRange,
  type DocxSelectionSnapshot,
} from "./docxSelectionSnapshot";
import type { DocxRange, DocxSelectionController } from "./docxSelectionTypes";

interface DocxSelectionToolbarOptions {
  path: string;
  model: DocxModel | null;
  controller: DocxSelectionController;
  clipboard: DocxClipboardContext;
  scrollRootRef: RefObject<HTMLElement | null>;
}

/** 选区快照：拖选、按住 Shift 移动时不跟，松手 / 松键后读一次；范围没变就沿用旧对象。 */
function useDocxSnapshot(options: DocxSelectionToolbarOptions): DocxSelectionSnapshot | null {
  const { model, controller, clipboard, scrollRootRef } = options;
  const [snapshot, setSnapshot] = useState<DocxSelectionSnapshot | null>(null);
  const inputRef = useRef({ model, controller, clipboard });
  inputRef.current = { model, controller, clipboard };
  useEffect(() => {
    let timer: number | null = null;
    let pointerDown = false;
    const read = () => {
      timer = null;
      const { model: current, controller: ctl, clipboard: ctx } = inputRef.current;
      const root = scrollRootRef.current;
      const next =
        current && root
          ? readDocxSelectionSnapshot({ controller: ctl, model: current, root, clipboard: ctx })
          : null;
      setSnapshot((prev) =>
        prev && next && sameDocxRange(prev.anchor, next.anchor) ? prev : next,
      );
    };
    const schedule = () => {
      if (pointerDown) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(read, 0);
    };
    const onPointerDown = () => {
      pointerDown = true;
    };
    const onPointerUp = () => {
      pointerDown = false;
      schedule();
    };
    const unsubscribe = controller.subscribe(schedule);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("keyup", schedule);
    document.addEventListener("selectionchange", schedule);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      unsubscribe();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("keyup", schedule);
      document.removeEventListener("selectionchange", schedule);
    };
  }, [controller, scrollRootRef]);
  return snapshot;
}

/** 按标注清单画高亮；model 变了或纸面重排（文本节点换掉）后下一帧重画。 */
function useDocxAnnotationHighlights(
  owner: string,
  model: DocxModel | null,
  annotations: readonly { anchor: DocxRange; color: AnnotationColor }[],
  scrollRootRef: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const root = scrollRootRef.current;
    if (!model || !root || annotations.length === 0) {
      clearDocxAnnotationPaint(owner);
      return;
    }
    let frame: number | null = null;
    const paint = () => {
      frame = null;
      const byColor = new Map<AnnotationColor, Range[]>();
      for (const item of annotations) {
        if (!isValidPoint(model, item.anchor.start) || !isValidPoint(model, item.anchor.end)) {
          continue;
        }
        const list = byColor.get(item.color) ?? [];
        list.push(...selectionPaintRanges(root, model, item.anchor));
        byColor.set(item.color, list);
      }
      paintDocxAnnotations(owner, byColor);
    };
    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(paint);
    };
    paint();
    const observer = new MutationObserver(schedule);
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [annotations, model, owner, scrollRootRef]);
  useEffect(() => () => clearDocxAnnotationPaint(owner), [owner]);
}

export function useDocxSelectionToolbar(options: DocxSelectionToolbarOptions) {
  const { path, model, controller, clipboard, scrollRootRef } = options;
  const owner = useId();
  const session = useEditorAnnotationSession<DocxRange>(path);
  const snapshot = useDocxSnapshot(options);
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  useDocxAnnotationHighlights(owner, model, session.annotations, scrollRootRef);

  const copy = useCallback(() => {
    const current = snapshotRef.current;
    if (!current || !model) return false;
    return copyByCommand(buildDocxClipboard(model, current.anchor, clipboard));
  }, [clipboard, model]);

  // 标注完收掉选区：跨段选区交给控制口，段内的原生选中折叠到末尾。
  const done = useCallback(() => {
    controller.clear();
    window.getSelection()?.collapseToEnd();
  }, [controller]);

  const toolbar = (
    <EditorSelectionToolbar
      selection={snapshot}
      session={session}
      copy={copy}
      onDone={done}
      scrollRootRef={scrollRootRef}
    />
  );
  const batchBar = <EditorAnnotationBatchBar session={session} />;
  return { toolbar, batchBar };
}
