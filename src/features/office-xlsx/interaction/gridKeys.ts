/**
 * 导航键 → 选区动作（设计附录 A.3 / §3.6，照 Excel）：方向键、Tab、Enter、PageUp/Down、Home、Ctrl+Home/End、Ctrl+A。
 * 由 api.handleNavKey 调用（XlsxCellEditor 先过编辑键表）；动作归约后把活动格滚进视口。
 * Ctrl+方向键：ctx.edge 给不出结果时走 queryEdge（worker query{kind:"edge"}），回来时选区没变才写回。
 * Esc：有复制虚线框时清掉（照 Excel）。
 */
import type { XlsxDir } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";
import { movingCorner } from "./selectionModel";
import type {
  XlsxCellPos,
  XlsxSelection,
  XlsxSelectionAction,
  XlsxSelectionContext,
} from "./selectionTypes";

export type XlsxNavDeps = {
  selection: XlsxSelection;
  ctx: XlsxSelectionContext;
  dispatch(action: XlsxSelectionAction): void;
  api: XlsxGridApi | null;
  /** 当前选区（异步结果回来时比对用）。 */
  current(): XlsxSelection;
  queryEdge(from: XlsxCellPos, dir: XlsxDir): Promise<XlsxCellPos | null>;
};

const ESCAPE_KEY = "Escape";

/** Ctrl+方向键的数据边界走 worker（含草稿）；结果可能超出网格，归约时会夹住。 */
export function sessionEdgeQuery(
  session: XlsxSessionHandle,
  sheetId: string,
): XlsxNavDeps["queryEdge"] {
  return (from, dir) =>
    session
      .query({ kind: "edge", sheetId, row: from.row, col: from.col, dir })
      .then((result) => (result.kind === "edge" ? { row: result.row, col: result.col } : null));
}

const ARROWS: Record<string, XlsxDir> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};
const SELECT_ALL_KEY = "a";

function actionFor(e: KeyboardEvent): XlsxSelectionAction | null {
  const ctrl = e.ctrlKey || e.metaKey;
  const dir = ARROWS[e.key];
  if (dir) return { type: "move", dir, extend: e.shiftKey, jump: ctrl };
  switch (e.key) {
    case "Tab":
      return ctrl || e.altKey
        ? null
        : { type: "move", dir: e.shiftKey ? "left" : "right", extend: false, jump: false };
    case "Enter":
      return ctrl || e.altKey
        ? null
        : { type: "move", dir: e.shiftKey ? "up" : "down", extend: false, jump: false };
    case "PageDown":
      return { type: "page", dir: e.altKey ? "right" : "down", extend: e.shiftKey };
    case "PageUp":
      return { type: "page", dir: e.altKey ? "left" : "up", extend: e.shiftKey };
    case "Home":
      return { type: ctrl ? "docStart" : "home", extend: e.shiftKey };
    case "End":
      return ctrl ? { type: "docEnd", extend: e.shiftKey } : null;
    default:
      return ctrl && !e.altKey && e.key.toLowerCase() === SELECT_ALL_KEY
        ? { type: "selectAll" }
        : null;
  }
}

/** 返回 true 表示已处理（调用方 preventDefault）。 */
export function handleGridNavKey(e: KeyboardEvent, deps: XlsxNavDeps): boolean {
  const api = deps.api;
  if (e.key === ESCAPE_KEY && api?.clipboardMark()) {
    api.setClipboardMark(null);
    return true;
  }
  const action = actionFor(e);
  if (!action) return false;
  if (action.type === "move" && action.jump) {
    const from = action.extend ? movingCorner(deps.selection) : deps.selection.active;
    if (!deps.ctx.edge(from, action.dir)) {
      jumpAsync(from, action.dir, action.extend, deps);
      return true;
    }
  }
  deps.dispatch(action);
  if (action.type !== "selectAll") scrollToFocus(deps, "extend" in action && action.extend);
  return true;
}

/** Shift 扩展时滚到移动的那一角，否则滚到活动格。 */
function scrollToFocus(deps: XlsxNavDeps, extend: boolean): void {
  const sel = deps.current();
  deps.api?.scrollIntoView(extend ? movingCorner(sel) : sel.active);
}

function jumpAsync(from: XlsxCellPos, dir: XlsxDir, extend: boolean, deps: XlsxNavDeps): void {
  const before = deps.selection;
  void deps
    .queryEdge(from, dir)
    .then((target) => {
      if (!target || deps.current() !== before) return;
      // click 带 shift = 扩到 target，不带 = 收成单块；都会夹到网格范围、按合并格扩
      deps.dispatch({ type: "click", pos: target, shift: extend, ctrl: false });
      scrollToFocus(deps, extend);
    })
    .catch(() => undefined);
}
