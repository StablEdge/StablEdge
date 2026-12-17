/**
 * PPT 编辑器接共用的选区工具栏：交当前选区快照、带引用复制、按待提交清单画高亮。
 * 四个按钮、写备注、引用到对话、新建对话和底栏都由共用组件做，这里不碰聊天侧。
 *
 * 返回两块：`canvasLayer` 放进画布（和选中框同一坐标系），`overlays` 放进编辑区那个
 * position:relative、不滚动的容器（浮条自己走 portal，底栏贴底居中）。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  NO_SELECTION,
  type PptxSelection,
} from "../../../components/editor/office/pptx/editing/pptxSelection";
import type { PptxSlide } from "../../../components/editor/office/pptx/model/pptxModel";
import type { PptxRenderItem } from "../../../components/editor/office/pptx/render/pptxShapeTreeRenderer";
import {
  EditorAnnotationBatchBar,
  EditorSelectionToolbar,
  useEditorAnnotationSession,
} from "../../editor/selection-toolbar";
import { PptxAnnotationCanvasLayer } from "./PptxAnnotationCanvasLayer";
import { copyBuiltReference } from "./pptxCopyReference";
import type { PptxSelectionAnchor } from "./pptxSelectionAnchor";
import type { PptxBuiltReference, PptxReferenceSource } from "./pptxSelectionReference";
import {
  isObjectLevelSelection,
  nextSnapshot,
  readPptxSelection,
  type PptxSelectionSnapshot,
  type PptxSelectionTarget,
} from "./pptxSelectionTarget";

/** `PointerEvent.button` 的左键。 */
const PRIMARY_BUTTON = 0;

interface UsePptxSelectionToolbarInput {
  /** 不开时什么都不挂（只读预览、测试里不需要工具栏的编辑器）。 */
  enabled: boolean;
  source: PptxReferenceSource;
  canvasRef: RefObject<HTMLDivElement | null>;
  scrollRootRef: RefObject<HTMLDivElement | null>;
  slide: PptxSlide | undefined;
  items: readonly PptxRenderItem[];
  selectedItems: readonly PptxRenderItem[];
  selection: PptxSelection;
  onSelect: (selection: PptxSelection) => void;
}

export interface PptxSelectionToolbarParts {
  canvasLayer: ReactNode;
  overlays: ReactNode;
}

export function usePptxSelectionToolbar({
  enabled,
  source,
  canvasRef,
  scrollRootRef,
  slide,
  items,
  selectedItems,
  selection,
  onSelect,
}: UsePptxSelectionToolbarInput): PptxSelectionToolbarParts {
  const session = useEditorAnnotationSession<PptxSelectionAnchor>(source.path);
  const [snapshot, setSnapshot] = useState<PptxSelectionSnapshot | null>(null);
  /** 当前选区的引用（复制用）；和快照同一次读出来。 */
  const builtRef = useRef<PptxBuiltReference | null>(null);
  const objectMode = isObjectLevelSelection(selection);
  const readRef = useRef<() => PptxSelectionTarget | null>(() => null);
  readRef.current = () =>
    enabled
      ? readPptxSelection({
          canvas: canvasRef.current,
          slide,
          selectedItems: objectMode ? selectedItems : [],
          source,
          visible: scrollRootRef.current?.getBoundingClientRect() ?? null,
        })
      : null;

  const refresh = useCallback((fresh: boolean) => {
    const target = readRef.current();
    builtRef.current = target?.reference ?? null;
    setSnapshot((previous) => nextSnapshot(previous, target, fresh));
  }, []);

  // 对象选区变了（点选、框选、加选、换页）就重读。
  const objectKey = objectMode ? selectedItems.map((item) => item.key).join("\n") : "";
  const slideIndex = slide?.index ?? null;
  useEffect(() => refresh(false), [refresh, enabled, slideIndex, objectKey]);

  // 在编辑区里拖选、双击选词、点选 / 框选对象、Shift+方向键选字：等浏览器把选区落定再读。
  // 编辑区外面（对话、浮条自己）的点击不算，不然对象还选着时点哪里都会把浮条叫回来。
  useEffect(() => {
    if (!enabled) return;
    let timer: number | null = null;
    const inEditor = (target: EventTarget | null) =>
      target instanceof Node && Boolean(scrollRootRef.current?.contains(target));
    const schedule = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        refresh(true);
      }, 0);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (event.button === PRIMARY_BUTTON && inEditor(event.target)) schedule();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey && inEditor(event.target)) schedule();
    };
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("keyup", onKeyUp);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("keyup", onKeyUp);
    };
  }, [enabled, refresh, scrollRootRef]);

  const copy = useCallback(() => copyBuiltReference(builtRef.current), []);
  // 标注完、提交完：收掉文字选区和对象选中，刚标的高亮才看得清。
  const onDone = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    onSelect(NO_SELECTION);
  }, [onSelect]);

  if (!enabled) return { canvasLayer: null, overlays: null };
  return {
    canvasLayer: slide ? (
      <PptxAnnotationCanvasLayer
        annotations={session.annotations}
        slideIndex={slide.index}
        items={items}
      />
    ) : null,
    overlays: (
      <>
        <EditorSelectionToolbar
          selection={snapshot}
          session={session}
          copy={copy}
          onDone={onDone}
          scrollRootRef={scrollRootRef}
        />
        <EditorAnnotationBatchBar session={session} />
      </>
    ),
  };
}
