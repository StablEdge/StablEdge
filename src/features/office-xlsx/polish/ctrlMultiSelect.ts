/**
 * Ctrl+单击 / Ctrl+拖选追加选区（A.8「11-19 16:2x」③）。
 * 按下时 dispatch 一次 `set`：原有各块保留，在末尾追加一个单格块并设为活动块（锚点 = 按下的格）；
 * 随后每次移动 dispatch `drag`。按约定 drag 只改 ranges[activeRange]、其余块不动，合并格扩成整块也由批 1 的归约做，
 * 这里不重复实现。Esc / 失焦取消时整体恢复按下前的选区。
 * Ctrl+点行号 / 列号（A.8「11-19 18:4x」）：发 selectRows / selectCols{append:true}，归约在末尾追加整行 / 整列块并切到
 * rows / cols 模式，之后的 drag 按模式只扩活动块。块数上限只在这里查，归约不重复查。
 * 不接管：非左键、同时按 Shift（交给归约当 Shift+点击）、编辑中（公式点选另管）、点在对象 / 角落 / 筛选按钮上。
 * macOS：追加选区用 ⌘+单击（同 Mac 版 Excel）；⌃+单击在 macOS 上是右键，不当多选（gridPointer 把它当右键按下）。
 */
import { isMacOS } from "../../../platform/os";
import type { XlsxCellPos, XlsxSelection } from "../interaction/selectionTypes";
import type { XlsxGridApi, XlsxHit, XlsxHitArea, XlsxPointerDrag } from "../ui/gridTypes";
import {
  XLSX_MULTI_RANGE_ERROR,
  XLSX_MULTI_RANGE_MAX,
  XLSX_PRIMARY_BUTTON,
  type XlsxMultiRangeError,
} from "./constants";
import { appendRange } from "./multiSelection";

export type CtrlSelectDeps = {
  api: XlsxGridApi;
  isEditing(): boolean;
  /** 超过上限等不能追加时通知（读屏 / 提示条），这次按下照样吞掉，不把已有多选区收成一块。 */
  onRejected?(error: XlsxMultiRangeError): void;
};

const INERT_DRAG: XlsxPointerDrag = { move() {}, end() {}, cancel() {} };
/** 拖动中经过这些区域时继续扩活动块（指针滑到表头上也照常扩）。 */
const DRAG_AREAS: ReadonlySet<XlsxHitArea> = new Set(["cell", "rowHeader", "colHeader"]);

function posOf(hit: XlsxHit): XlsxCellPos {
  return { row: hit.row, col: hit.col };
}

/** 按下前的块：选中了浮动对象时格子选区虽保留但不显示，Ctrl+点格子就从这些块接着加。 */
export function appendCellBlock(
  sel: XlsxSelection,
  pos: XlsxCellPos,
): { selection: XlsxSelection } | { error: XlsxMultiRangeError } {
  const cell = { r0: pos.row, c0: pos.col, r1: pos.row, c1: pos.col };
  const next = appendRange(sel.ranges, cell);
  if (!next.check.ok) return { error: next.check.error };
  return {
    selection: {
      ranges: next.ranges,
      activeRange: next.activeRange,
      active: pos,
      anchor: pos,
      mode: "cells",
      object: null,
    },
  };
}

function reject(deps: CtrlSelectDeps, error: XlsxMultiRangeError): XlsxPointerDrag {
  deps.onRejected?.(error);
  return INERT_DRAG;
}

/**
 * 这次按下是否带「追加选区」修饰键：Windows 只认 Ctrl（原口径不变）；macOS 只认 ⌘，
 * 同时按着 ⌃ 的不算（⌃+点击是右键）。
 */
export function isAppendSelectModifier(
  e: Pick<MouseEvent, "ctrlKey" | "metaKey">,
  mac: boolean = isMacOS(),
): boolean {
  return mac ? Boolean(e.metaKey) && !e.ctrlKey : e.ctrlKey;
}

export function interceptCtrlSelect(
  deps: CtrlSelectDeps,
  hit: XlsxHit,
  e: PointerEvent,
): XlsxPointerDrag | null {
  if (!isAppendSelectModifier(e) || e.shiftKey || e.altKey || e.button !== XLSX_PRIMARY_BUTTON)
    return null;
  if (!DRAG_AREAS.has(hit.area) || deps.isEditing()) return null;
  const { api } = deps;
  const before = api.selection();
  if (hit.area === "cell") {
    const appended = appendCellBlock(before, posOf(hit));
    if ("error" in appended) return reject(deps, appended.error);
    api.dispatch({ type: "set", selection: appended.selection });
  } else {
    if (before.ranges.length >= XLSX_MULTI_RANGE_MAX)
      return reject(deps, XLSX_MULTI_RANGE_ERROR.TOO_MANY);
    const at = hit.area === "rowHeader" ? hit.row : hit.col;
    const type = hit.area === "rowHeader" ? "selectRows" : "selectCols";
    api.dispatch({ type, from: at, to: at, append: true });
  }
  api.dispatch({ type: "drag", pos: posOf(hit) });
  let last = posOf(hit);
  const dragTo = (next: XlsxHit) => {
    if (!DRAG_AREAS.has(next.area) || (next.row === last.row && next.col === last.col)) return;
    last = posOf(next);
    api.dispatch({ type: "drag", pos: last });
  };
  return {
    move: (next) => dragTo(next),
    end: (next) => {
      if (next) dragTo(next);
    },
    cancel: () => api.dispatch({ type: "set", selection: before }),
  };
}
