/**
 * 选区键盘：Ctrl+A 全选正文；Shift+方向键 / Home / End 扩选（正在编辑的段落里只在到达段落边界时接手，
 * 段内仍由浏览器处理）；Esc 收起选区、焦点回编辑器；不带 Shift 的方向键收起并把光标落到一端。打字、删除、剪切、粘贴不在这里（接收框负责）。
 */
import type { KeyboardEvent } from "react";

import type { DocxModel } from "../model/docxModel";
import {
  DOCX_SELECTION_DIRECTION,
  DOCX_SELECTION_KEY,
  DOCX_SNAP_BIAS,
  type DocxSelectionDirection,
} from "./docxSelectionConstants";
import { caretRect, pointAtLineEdge, pointByLine } from "./docxSelectionGeometry";
import {
  editingHostOf,
  editingTextLength,
  nativeEnds,
  type DocxSelectionEngine,
} from "./docxSelectionEngine";
import { landCaretAt } from "./docxSelectionCaret";
import {
  documentEnd,
  documentStart,
  orderedRange,
  selectAllRange,
  stepPoint,
} from "./docxSelectionModel";
import type { DocxPoint } from "./docxSelectionTypes";

const MOVE_KIND = {
  CHAR: "char",
  LINE: "line",
  LINE_EDGE: "lineEdge",
  DOCUMENT: "document",
} as const;
type MoveKind = (typeof MOVE_KIND)[keyof typeof MOVE_KIND];

interface Move {
  kind: MoveKind;
  direction: DocxSelectionDirection;
}

const { BACKWARD, FORWARD } = DOCX_SELECTION_DIRECTION;

function moveOf(event: KeyboardEvent<HTMLElement>): Move | null {
  const ctrl = event.ctrlKey || event.metaKey;
  switch (event.key) {
    case DOCX_SELECTION_KEY.LEFT:
      return { kind: MOVE_KIND.CHAR, direction: BACKWARD };
    case DOCX_SELECTION_KEY.RIGHT:
      return { kind: MOVE_KIND.CHAR, direction: FORWARD };
    case DOCX_SELECTION_KEY.UP:
      return { kind: MOVE_KIND.LINE, direction: BACKWARD };
    case DOCX_SELECTION_KEY.DOWN:
      return { kind: MOVE_KIND.LINE, direction: FORWARD };
    case DOCX_SELECTION_KEY.HOME:
      return { kind: ctrl ? MOVE_KIND.DOCUMENT : MOVE_KIND.LINE_EDGE, direction: BACKWARD };
    case DOCX_SELECTION_KEY.END:
      return { kind: ctrl ? MOVE_KIND.DOCUMENT : MOVE_KIND.LINE_EDGE, direction: FORWARD };
    default:
      return null;
  }
}

function moved(
  root: HTMLElement,
  model: DocxModel,
  focus: DocxPoint,
  move: Move,
): DocxPoint | null {
  const forward = move.direction === FORWARD;
  switch (move.kind) {
    case MOVE_KIND.CHAR:
      return stepPoint(model, focus, move.direction);
    case MOVE_KIND.LINE:
      return (
        pointByLine(
          root,
          focus,
          move.direction,
          forward ? DOCX_SNAP_BIAS.AFTER : DOCX_SNAP_BIAS.BEFORE,
        ) ?? (forward ? documentEnd(model) : documentStart(model))
      );
    case MOVE_KIND.LINE_EDGE:
      return pointAtLineEdge(root, focus, forward);
    case MOVE_KIND.DOCUMENT:
      return forward ? documentEnd(model) : documentStart(model);
  }
}

/** 编辑中的段落：方向键到了段落边界才由选区接手，段内照旧给浏览器。 */
function atParagraphEdge(
  host: HTMLElement,
  root: HTMLElement,
  focus: DocxPoint,
  move: Move,
): boolean {
  const forward = move.direction === FORWARD;
  switch (move.kind) {
    case MOVE_KIND.DOCUMENT:
      return true;
    case MOVE_KIND.LINE_EDGE:
      return false;
    case MOVE_KIND.CHAR:
      return forward ? focus.offset >= editingTextLength(host) : focus.offset === 0;
    case MOVE_KIND.LINE: {
      const caret = caretRect(root, focus);
      const box = host.getBoundingClientRect();
      if (!caret) return false;
      return forward
        ? box.bottom - caret.bottom < caret.height
        : caret.top - box.top < caret.height;
    }
  }
}

/** 处理了就返回 true（已 preventDefault）。 */
export function handleDocxSelectionKey(
  event: KeyboardEvent<HTMLElement>,
  engine: DocxSelectionEngine,
): boolean {
  if (event.altKey || event.nativeEvent.isComposing) return false;
  const target = event.target;
  const host = editingHostOf(target);
  const fromSink = target === engine.sink();
  const fromRoot = target === engine.editorRoot();
  // 批注输入框、修订人输入框等别的控件里的按键不管。
  if (!host && !fromSink && !fromRoot) return false;
  const model = engine.model();
  const root = engine.root();
  if (!model || !root) return false;
  const ctrl = event.ctrlKey || event.metaKey;

  if (ctrl && !event.shiftKey && event.key.toLowerCase() === DOCX_SELECTION_KEY.SELECT_ALL) {
    const all = selectAllRange(model);
    if (!all) return false;
    event.preventDefault();
    engine.select(all.start, all.end, { focusSink: true });
    return true;
  }
  if (event.key === DOCX_SELECTION_KEY.ESCAPE && fromSink) {
    event.preventDefault();
    engine.clear(true);
    return true;
  }
  const move = moveOf(event);
  if (!move) return false;
  if (!event.shiftKey) {
    const current = engine.current();
    if (!fromSink || !current) return false;
    // 收起选区：往前的键落在起点，往后的键落在终点，回到单段编辑。
    event.preventDefault();
    const range = orderedRange(model, current.anchor, current.focus);
    const point = move.direction === FORWARD ? range.end : range.start;
    engine.clear(false);
    landCaretAt(root, point, () => engine.select(point, point, { focusSink: true }));
    return true;
  }
  const ends = host ? nativeEnds(host) : engine.current();
  if (!ends) return false;
  if (host && !atParagraphEdge(host, root, ends.focus, move)) return false;
  const next = moved(root, model, ends.focus, move);
  event.preventDefault();
  if (next) engine.select(ends.anchor, next, { focusSink: true, reveal: true });
  return true;
}
