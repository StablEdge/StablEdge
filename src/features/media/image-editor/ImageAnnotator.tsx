import { useCallback, useEffect, useImperativeHandle, useRef, type Ref } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { AnnotatorToolbar } from "./AnnotatorToolbar";
import {
  exportAnnotatedImage,
  AnnotatorExportError,
  EXPORT_ERROR_IMAGE_LOAD_FAILED,
} from "./exportImage";
import { drawSelection, drawShape, drawShapes, resolveSelectionColor } from "./renderShapes";
import type { Size } from "./shapes";
import { TextBoxOverlay } from "./TextBoxOverlay";
import { useAnnotatorEditor } from "./useAnnotatorEditor";
import { useAnnotatorKeys } from "./useAnnotatorKeys";
import { useAnnotatorPointer } from "./useAnnotatorPointer";
import { useFittedImage } from "./useFittedImage";

/** 外层通过 ref 拿到的命令式句柄。 */
export interface ImageAnnotatorHandle {
  /** 按原图尺寸把底图和标注合成 PNG。 */
  exportPng: () => Promise<Blob>;
  /** 相对原图是否有改动（撤销回原样时为 false）。 */
  hasChanges: () => boolean;
  /** 清空全部标注与历史（「放弃修改」后复用同一实例时调用）。 */
  reset: () => void;
}

export interface ImageAnnotatorProps {
  /** data URL 或 blob URL。 */
  imageSrc: string;
  /** 已知原图尺寸时传入，省去等图片解码；不传则取 `naturalWidth/Height`。 */
  naturalSize?: Size;
  /** 改动数变化时回调（0 表示无改动），外层据此显示「未保存 · N 处改动」。 */
  onDirtyChange?: (count: number) => void;
  /** 不在编辑器内部消费 Esc 时不传，Esc 会冒泡给外层（如退出编辑模式）。 */
  onEscape?: () => void;
  /** 外层弹出确认框等子弹层时置 false，暂停快捷键。默认 true。 */
  keyboardEnabled?: boolean;
  /**
   * 工具条的挂载点：给了（含尚未就绪的 null）就以按钮组形式 portal 进去，
   * 由外层工具栏统一摆放；不给时自带外框放在画布上方（占一行，不压画布）。
   */
  toolbarSlot?: HTMLElement | null;
  ref?: Ref<ImageAnnotatorHandle>;
}

const LOADER_ICON_SIZE = 28;

function devicePixelRatioSafe(): number {
  return typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
}

function sizeCanvas(canvas: HTMLCanvasElement, display: Size, dpr: number) {
  const width = Math.round(display.width * dpr);
  const height = Math.round(display.height * dpr);
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

/** 图片标注编辑器本体：画布 + 浮动工具条 + 文字框浮层。保存类按钮由外层提供。 */
export function ImageAnnotator({
  imageSrc,
  naturalSize: naturalSizeHint,
  onDirtyChange,
  onEscape,
  keyboardEnabled = true,
  toolbarSlot,
  ref,
}: ImageAnnotatorProps) {
  const { t } = useTranslation("chat");
  const containerRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const annotationCanvasRef = useRef<HTMLCanvasElement>(null);
  const fitted = useFittedImage(imageSrc, naturalSizeHint, containerRef);
  const { image, naturalSize, scale, displaySize } = fitted;
  const editor = useAnnotatorEditor(naturalSize);
  const { shapes, selectedId, textSession } = editor;

  const pointer = useAnnotatorPointer({
    tool: editor.tool,
    shapes,
    scale,
    naturalSize,
    strokeStyle: editor.strokeStyle,
    textEditing: textSession !== null,
    onSelect: editor.setSelectedId,
    onCommit: editor.commit,
    onRequestText: editor.openText,
  });

  useAnnotatorKeys({
    enabled: keyboardEnabled,
    editingText: textSession !== null,
    onTool: editor.setTool,
    onUndo: editor.undo,
    onRedo: editor.redo,
    onDelete: editor.deleteSelected,
    onEscape,
  });

  useEffect(() => {
    onDirtyChange?.(editor.changeCount);
  }, [editor.changeCount, onDirtyChange]);

  useEffect(() => {
    const canvas = baseCanvasRef.current;
    if (!canvas || !image || !displaySize) return;
    const dpr = devicePixelRatioSafe();
    sizeCanvas(canvas, displaySize, dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  }, [image, displaySize]);

  const visibleShapes = pointer.movingShapes ?? shapes;
  const { draft } = pointer;
  useEffect(() => {
    const canvas = annotationCanvasRef.current;
    if (!canvas || !displaySize) return;
    const dpr = devicePixelRatioSafe();
    sizeCanvas(canvas, displaySize, dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
    drawShapes(ctx, visibleShapes, textSession?.shapeId);
    if (draft) drawShape(ctx, draft);
    const selected = selectedId ? visibleShapes.find((s) => s.id === selectedId) : undefined;
    if (selected) drawSelection(ctx, selected, scale, resolveSelectionColor());
  }, [displaySize, draft, scale, selectedId, textSession?.shapeId, visibleShapes]);

  const exportPng = useCallback((): Promise<Blob> => {
    if (!image || !naturalSize) {
      return Promise.reject(new AnnotatorExportError(EXPORT_ERROR_IMAGE_LOAD_FAILED));
    }
    return exportAnnotatedImage({ image, naturalSize, shapes });
  }, [image, naturalSize, shapes]);

  const { changeCount, reset } = editor;
  const hasChanges = useCallback(() => changeCount > 0, [changeCount]);
  useImperativeHandle(ref, () => ({ exportPng, hasChanges, reset }), [
    exportPng,
    hasChanges,
    reset,
  ]);

  const cursorClass = editor.tool === "select" ? "cursor-default" : "cursor-crosshair";
  const slotted = toolbarSlot !== undefined;
  const toolbar = (
    <AnnotatorToolbar
      variant={slotted ? "inline" : "floating"}
      tool={editor.tool}
      colorId={editor.colorId}
      lineWidthTier={editor.lineWidthTier}
      fontSizeTier={editor.fontSizeTier}
      canUndo={editor.canUndo}
      canRedo={editor.canRedo}
      hasSelection={selectedId !== null}
      onToolChange={editor.setTool}
      onColorChange={editor.changeColor}
      onLineWidthChange={editor.setLineWidthTier}
      onFontSizeChange={editor.setFontSizeTier}
      onUndo={editor.undo}
      onRedo={editor.redo}
      onDelete={editor.deleteSelected}
    />
  );

  return (
    <div className="relative flex h-full w-full flex-col">
      {slotted ? (
        toolbarSlot && createPortal(toolbar, toolbarSlot)
      ) : (
        <div className="flex shrink-0 justify-center pt-3">{toolbar}</div>
      )}
      <div className="min-h-0 flex-1 overflow-hidden p-4">
        <div ref={containerRef} className="flex h-full w-full items-center justify-center">
          {fitted.status === "failed" ? (
            <span className="text-body text-fg-muted">{t("imageEditor.loadFailed")}</span>
          ) : !displaySize ? (
            <Loader2
              size={LOADER_ICON_SIZE}
              className="animate-spin text-fg-muted"
              aria-label={t("imageEditor.loading")}
            />
          ) : (
            <div
              className={`relative shrink-0 touch-none select-none shadow-2xl ${cursorClass}`}
              style={{ width: displaySize.width, height: displaySize.height }}
              {...pointer.handlers}
            >
              <canvas
                ref={baseCanvasRef}
                className="absolute inset-0 h-full w-full"
                aria-hidden="true"
              />
              <canvas
                ref={annotationCanvasRef}
                className="absolute inset-0 h-full w-full"
                aria-label={t("imageEditor.canvasLabel")}
                role="img"
              />
              {textSession && (
                <TextBoxOverlay
                  key={textSession.shapeId ?? `${textSession.x},${textSession.y}`}
                  session={textSession}
                  scale={scale}
                  onCommit={editor.commitText}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
