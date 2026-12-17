import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { ScreenshotOverlayBootstrap } from "../../platform/screenshot";
import {
  annotationReducer,
  EMPTY_ANNOTATIONS,
  hasAnnotations,
  isMeaningfulAnnotation,
  type Annotation,
} from "./annotationModel";
import { brushDiameterCssPx, loadMosaicBrush, saveMosaicBrush } from "./brushPreference";
import {
  ANNOTATION_TOOL,
  DEFAULT_ANNOTATION_COLOR,
  HANDLE_HIT_CSS_PX,
  SCREENSHOT_I18N_NS,
  type AnnotationColor,
  type AnnotationTool,
  type MosaicBrush,
} from "./constants";
import { composeSelectionPng } from "./exportSelection";
import { isEmptyRect, pointInRect, rectToCss, toPhysicalPoint } from "./geometry";
import type { MosaicColorCache } from "./mosaic";
import { OverlayTextInput } from "./OverlayTextInput";
import { OverlayToolbar } from "./OverlayToolbar";
import { SelectionFrame } from "./SelectionFrame";
import { cursorFor, pressAction, startAnnotation, textFontPx, type StageState } from "./stageModel";
import { usePreviewLayer, useStrokeBatcher } from "./useAnnotationCanvas";
import { capturePointer, useSelection } from "./useSelection";
import { useTextDraft } from "./useTextDraft";

const HINT_CLASS =
  "pointer-events-none absolute left-1/2 top-4 z-30 -translate-x-1/2 whitespace-nowrap rounded-full bg-scrim-soft px-3 py-1 text-caption text-on-scrim";

export interface OverlayStageProps {
  boot: ScreenshotOverlayBootstrap;
  frame: ImageData;
  inactive: boolean;
  busy: boolean;
  commitFailed: boolean;
  onClaim: () => void;
  onCancel: () => void;
  onCommit: (producePng: () => Promise<Blob>) => Promise<void>;
}

/** 框选与标注舞台：拉框、移动、缩放、画标注、文字输入、键盘与右键，完成时导出。 */
export function OverlayStage(props: OverlayStageProps) {
  const { boot, frame, inactive, busy, onClaim, onCancel, onCommit } = props;
  const { t } = useTranslation(SCREENSHOT_I18N_NS);
  const bounds = useMemo(() => ({ width: frame.width, height: frame.height }), [frame]);
  // 指针换算用 devicePixelRatio；线宽、字号这类「画多粗」按宿主给的 scale_factor。
  const [pointerScale] = useState(() => window.devicePixelRatio || boot.scale_factor);
  const drawScale = boot.scale_factor;
  const sel = useSelection(bounds, pointerScale);
  const { selection, gesture, clear: clearSelection } = sel;
  const text = useTextDraft();
  const { draft, current: currentText, take: takeText, discard: discardText } = text;
  const [annotations, dispatch] = useReducer(annotationReducer, EMPTY_ANNOTATIONS);
  const [tool, setTool] = useState<AnnotationTool | null>(null);
  const [color, setColor] = useState<AnnotationColor>(DEFAULT_ANNOTATION_COLOR);
  const [brush, setBrush] = useState<MosaicBrush>(loadMosaicBrush);
  const batcher = useStrokeBatcher(dispatch);
  const [cursor, setCursor] = useState("crosshair");
  const drawing = useRef(false);
  const previewRef = useRef<HTMLCanvasElement>(null);
  const cacheRef = useRef<MosaicColorCache>(new Map());
  const annotated = hasAnnotations(annotations) || draft !== null;
  const stage: StageState = {
    selection,
    tool,
    annotated,
    handleTolerance: HANDLE_HIT_CSS_PX * pointerScale,
  };

  // 选区没了（右键清掉、缩成一条线）：标注跟着清空。
  useEffect(() => {
    if (selection) return;
    dispatch({ type: "reset" });
    discardText();
  }, [selection, discardText]);

  // 预览：整屏物理像素的标注层（裁剪到选区）；已落定的画在底图里，每帧只重画正在画的一笔。
  usePreviewLayer({
    canvasRef: previewRef,
    annotations,
    selection,
    frame,
    bounds,
    cache: cacheRef.current,
    scale: drawScale,
  });

  const commitText = useCallback(() => {
    const taken = takeText();
    if (taken) dispatch({ type: "add", annotation: taken });
  }, [takeText]);

  const clearAll = useCallback(() => {
    discardText();
    dispatch({ type: "reset" });
    setTool(null);
    clearSelection();
  }, [discardText, clearSelection]);

  // 别的屏抢先认领：本屏不留选区。
  useEffect(() => {
    if (inactive) clearAll();
  }, [inactive, clearAll]);

  const undo = useCallback(() => {
    if (currentText()) discardText();
    else dispatch({ type: "undo" });
  }, [currentText, discardText]);

  const done = useCallback(() => {
    if (!selection || isEmptyRect(selection) || busy) return;
    // 还在输入的文字也算进去。
    const pending = takeText();
    const items: Annotation[] = [...annotations.items];
    if (pending && isMeaningfulAnnotation(pending)) {
      items.push(pending);
      dispatch({ type: "add", annotation: pending });
    }
    const rect = selection;
    void onCommit(() => composeSelectionPng(frame, rect, items, cacheRef.current));
  }, [selection, busy, takeText, annotations.items, onCommit, frame]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 文字框自己处理 Enter / Esc；Ctrl+Z 在文字框里是撤销输入。
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      } else if (event.key === "Enter") {
        event.preventDefault();
        done();
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel, done, undo]);

  const toPhysical = (event: { clientX: number; clientY: number }) =>
    toPhysicalPoint(event.clientX, event.clientY, pointerScale, bounds);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || inactive || busy) return;
    onClaim();
    // 有文字在输入：这一下只是「点别处落定」。
    if (currentText()) {
      commitText();
      return;
    }
    const point = toPhysical(event);
    const action = pressAction(stage, point);
    switch (action.kind) {
      case "resize":
        if (selection) sel.startResize(action.handle, selection);
        break;
      case "text":
        text.open(point, color, textFontPx(drawScale));
        return;
      case "draw": {
        const annotation = tool
          ? startAnnotation(tool, point, color, drawScale, brushDiameterCssPx(brush))
          : null;
        if (!annotation) return;
        dispatch({ type: "begin", annotation });
        drawing.current = true;
        break;
      }
      case "move":
        if (selection) sel.startMove(point, selection);
        break;
      case "create":
        sel.startCreate(point);
        break;
      case "none":
        return;
    }
    capturePointer(event);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const point = toPhysical(event);
    if (drawing.current) {
      batcher.push(point);
      return;
    }
    if (gesture !== "none") {
      sel.update(point);
      return;
    }
    setCursor(cursorFor(stage, point, inactive));
  };

  const onPointerUp = () => {
    if (drawing.current) {
      drawing.current = false;
      batcher.flush();
      dispatch({ type: "finish" });
      return;
    }
    sel.end();
  };

  const selectionCss = selection ? rectToCss(selection, pointerScale) : null;

  return (
    <>
      <div
        data-testid="screenshot-stage"
        className="absolute inset-0 touch-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={(event) => {
          if (tool === ANNOTATION_TOOL.TEXT || !selection) return;
          if (pointInRect(selection, toPhysical(event))) done();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (busy) return;
          if (selection) clearAll();
          else onCancel();
        }}
      >
        <canvas
          ref={previewRef}
          width={bounds.width}
          height={bounds.height}
          className="pointer-events-none absolute inset-0 h-full w-full"
        />
        <SelectionFrame
          selection={selectionCss}
          sizeText={
            selection
              ? t("selection.size", { width: selection.width, height: selection.height })
              : null
          }
          showHandles={gesture === "none" || gesture === "resize"}
          inactive={inactive}
        />
      </div>
      {!selection && !inactive && gesture === "none" && (
        <div className={HINT_CLASS}>{t("hint.select")}</div>
      )}
      {props.commitFailed && <div className={HINT_CLASS}>{t("error.commitFailed")}</div>}
      {selectionCss && gesture === "none" && (
        <OverlayToolbar
          selection={selectionCss}
          tool={tool}
          color={color}
          brush={brush}
          canUndo={annotated}
          busy={busy}
          onTool={(next) => {
            commitText();
            setTool((prev) => (prev === next ? null : next));
          }}
          onColor={(next) => {
            setColor(next);
            text.recolor(next);
          }}
          onBrush={(next) => {
            setBrush(next);
            saveMosaicBrush(next);
          }}
          onUndo={undo}
          onCancel={onCancel}
          onDone={done}
        />
      )}
      {draft && (
        <OverlayTextInput
          at={{ x: draft.at.x / pointerScale, y: draft.at.y / pointerScale }}
          fontCssPx={draft.fontPx / pointerScale}
          color={draft.color}
          value={draft.value}
          onChange={text.change}
          onCommit={commitText}
          onDiscard={discardText}
        />
      )}
    </>
  );
}
