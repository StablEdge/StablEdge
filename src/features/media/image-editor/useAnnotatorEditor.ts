import { useCallback, useMemo, useState } from "react";
import {
  ANNOTATOR_COLOR_BLACK,
  ANNOTATOR_COLOR_VALUES,
  ANNOTATOR_COLOR_WHITE,
  DEFAULT_ANNOTATOR_TOOL,
  DEFAULT_FONT_SIZE_TIER,
  DEFAULT_LINE_WIDTH_TIER,
  FONT_SIZE_BASE_PX,
  LINE_WIDTH_BASE_PX,
  type AnnotatorColorId,
  type AnnotatorTool,
  type FontSizeTier,
  type LineWidthTier,
} from "./annotatorConstants";
import {
  canRedo,
  canUndo,
  changeCount,
  createAnnotatorHistory,
  recordChange,
  redoChange,
  undoChange,
  type AnnotatorHistory,
} from "./annotatorHistory";
import {
  nextShapeId,
  removeShape,
  replaceShape,
  sizeScaleFor,
  type Point,
  type Shape,
  type Size,
  type TextShape,
} from "./shapes";
import type { TextEditSession } from "./TextBoxOverlay";

const EMPTY_SHAPES: Shape[] = [];
const DEFAULT_COLOR_ID: AnnotatorColorId = "red";

/** 把颜色 id 换成实际色值；`mono` 用当前的黑 / 白。 */
export function resolveColor(id: AnnotatorColorId, mono: string): string {
  return id === "mono" ? mono : ANNOTATOR_COLOR_VALUES[id];
}

/** 提交文字框：空文本丢弃（编辑已有文字时等于删除），内容没变不记历史。 */
export function applyTextCommit(
  shapes: readonly Shape[],
  session: TextEditSession,
  text: string,
  createId: () => string,
): readonly Shape[] {
  const trimmed = text.replace(/\s+$/, "");
  const existing = session.shapeId ? shapes.find((s) => s.id === session.shapeId) : undefined;
  if (!trimmed.trim()) return existing ? removeShape(shapes, existing.id) : shapes;
  if (existing?.type === "text") {
    return existing.text === trimmed
      ? shapes
      : replaceShape(shapes, { ...existing, text: trimmed });
  }
  const shape: TextShape = {
    id: createId(),
    type: "text",
    x: session.x,
    y: session.y,
    text: trimmed,
    color: session.color,
    fontSize: session.fontSize,
  };
  return [...shapes, shape];
}

/** 编辑器状态：形状历史、当前工具与样式、选中项、文字框会话。 */
export function useAnnotatorEditor(naturalSize: Size | null) {
  const [history, setHistory] = useState<AnnotatorHistory<readonly Shape[]>>(() =>
    createAnnotatorHistory<readonly Shape[]>(EMPTY_SHAPES),
  );
  const [tool, setToolState] = useState<AnnotatorTool>(DEFAULT_ANNOTATOR_TOOL);
  const [colorId, setColorId] = useState<AnnotatorColorId>(DEFAULT_COLOR_ID);
  const [mono, setMono] = useState<string>(ANNOTATOR_COLOR_BLACK);
  const [lineWidthTier, setLineWidthTier] = useState<LineWidthTier>(DEFAULT_LINE_WIDTH_TIER);
  const [fontSizeTier, setFontSizeTier] = useState<FontSizeTier>(DEFAULT_FONT_SIZE_TIER);
  const [rawSelectedId, setSelectedId] = useState<string | null>(null);
  const [textSession, setTextSession] = useState<TextEditSession | null>(null);

  const shapes = history.present;
  const sizeScale = naturalSize ? sizeScaleFor(naturalSize) : 1;
  const color = resolveColor(colorId, mono);
  const strokeStyle = useMemo(
    () => ({ stroke: color, width: LINE_WIDTH_BASE_PX[lineWidthTier] * sizeScale }),
    [color, lineWidthTier, sizeScale],
  );

  const commit = useCallback((next: readonly Shape[]) => {
    setHistory((h) => recordChange(h, next));
  }, []);

  // 撤销 / 重做可能让选中的形状消失，选中态按当前形状列表派生，不另行同步。
  const selectedId =
    rawSelectedId && shapes.some((s) => s.id === rawSelectedId) ? rawSelectedId : null;

  const undo = useCallback(() => setHistory(undoChange), []);
  const redo = useCallback(() => setHistory(redoChange), []);

  const deleteSelected = useCallback(() => {
    if (!selectedId) return;
    commit(removeShape(shapes, selectedId));
    setSelectedId(null);
  }, [commit, selectedId, shapes]);

  const setTool = useCallback((next: AnnotatorTool) => {
    setToolState(next);
    if (next !== "select") setSelectedId(null);
  }, []);

  const changeColor = useCallback(
    (id: AnnotatorColorId) => {
      if (id === "mono" && colorId === "mono") {
        setMono((m) =>
          m === ANNOTATOR_COLOR_BLACK ? ANNOTATOR_COLOR_WHITE : ANNOTATOR_COLOR_BLACK,
        );
      }
      setColorId(id);
    },
    [colorId],
  );

  const openText = useCallback(
    (point: Point, existing: TextShape | null) => {
      setSelectedId(null);
      setTextSession(
        existing
          ? {
              shapeId: existing.id,
              x: existing.x,
              y: existing.y,
              text: existing.text,
              color: existing.color,
              fontSize: existing.fontSize,
            }
          : {
              shapeId: null,
              x: point.x,
              y: point.y,
              text: "",
              color,
              fontSize: FONT_SIZE_BASE_PX[fontSizeTier] * sizeScale,
            },
      );
    },
    [color, fontSizeTier, sizeScale],
  );

  const commitText = useCallback(
    (text: string) => {
      if (!textSession) return;
      commit(applyTextCommit(shapes, textSession, text, nextShapeId));
      setTextSession(null);
    },
    [commit, shapes, textSession],
  );

  const reset = useCallback(() => {
    setHistory(createAnnotatorHistory<readonly Shape[]>(EMPTY_SHAPES));
    setSelectedId(null);
    setTextSession(null);
  }, []);

  return {
    shapes,
    tool,
    setTool,
    colorId,
    changeColor,
    lineWidthTier,
    setLineWidthTier,
    fontSizeTier,
    setFontSizeTier,
    strokeStyle,
    selectedId,
    setSelectedId,
    textSession,
    openText,
    commitText,
    commit,
    undo,
    redo,
    deleteSelected,
    reset,
    canUndo: canUndo(history),
    canRedo: canRedo(history),
    changeCount: changeCount(history),
  };
}
