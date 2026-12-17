/**
 * 编辑键（设计 7.1～7.4、附录 A.4，批 2）：XlsxCellEditor 的 onKeyDown 在组字判断之后、导航之前调 handleEditKey。
 * 按键 → 命令见 editKeys.ts（纯函数）；这里执行命令：开始 / 提交 / 取消编辑、Delete 清空、撤销重做、Ctrl+X 剪切框、
 * Esc 清复制框。返回值：
 * - "prevent"：已处理，调用方 preventDefault，不再导航；
 * - "pass"：已处理但让浏览器继续（打字开始编辑时把字符送进输入框）；
 * - null：不是编辑键。在编辑中时调用方也不导航（方向键在文字里移光标），就绪时交给网格导航。
 */
import { cellEditText, commitCellOps } from "../data/cellCommit";
import type { XlsxCellDraft } from "../data/cellDraft";
import type { XlsxGridApi } from "../ui/gridTypes";
import type { XlsxEditing } from "../ui/xlsxEditContext";
import { decideEditKey, type MoveDir } from "./editKeys";

export type EditKeyResult = "prevent" | "pass" | null;

export type EditKeyContext = {
  api: XlsxGridApi;
  editing: XlsxEditing;
  textarea: HTMLTextAreaElement | null;
};

/** 本表正在编辑的那一格；别的表的草稿不算。 */
export function draftHere(ctx: Pick<EditKeyContext, "api" | "editing">): XlsxCellDraft | null {
  const draft = ctx.editing.draft.get();
  return draft && draft.sheetId === ctx.api.sheetId ? draft : null;
}

/** 在活动格开始编辑。keep = 带原值（F2 / 双击），否则从 initial 开始输入。 */
export function beginEdit(
  ctx: Pick<EditKeyContext, "api" | "editing">,
  keep: boolean,
  initial = "",
  from: XlsxCellDraft["from"] = "cell",
): void {
  const { api, editing } = ctx;
  const pos = api.selection().active;
  const original = cellEditText(api.cellAt(pos));
  editing.draft.set({
    mode: keep ? "edit" : "enter",
    sheetId: api.sheetId,
    row: pos.row,
    col: pos.col,
    text: keep ? original : initial,
    original,
    from,
  });
}

/** 提交正在编辑的格子；move 给了就把活动格挪一格。没改动时不发 op。 */
export function commitEdit(
  ctx: Pick<EditKeyContext, "api" | "editing">,
  move: MoveDir | null,
  fillSelection = false,
): void {
  const { api, editing } = ctx;
  const draft = draftHere(ctx);
  if (!draft) return;
  editing.draft.set(null);
  const sel = api.selection();
  const fill = fillSelection ? (sel.ranges[sel.activeRange] ?? null) : null;
  if (draft.text !== draft.original || fill) {
    const ops = commitCellOps(draft.sheetId, draft, draft.text, fill);
    // 失败由控制器出提示；网格保持原值
    void editing.runOps(ops).catch(() => undefined);
  }
  if (move) api.dispatch({ type: "move", dir: move, extend: false, jump: false });
}

function insertNewline(ctx: EditKeyContext): void {
  const area = ctx.textarea;
  if (!area) return;
  area.setRangeText("\n", area.selectionStart, area.selectionEnd, "end");
  ctx.editing.draft.setText(area.value);
}

function isCutKey(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "x";
}

export function handleEditKey(e: KeyboardEvent, ctx: EditKeyContext): EditKeyResult {
  const { api, editing } = ctx;
  const draft = draftHere(ctx);
  if (!draft) {
    if (e.key === "Escape" && api.clipboardMark()) {
      api.setClipboardMark(null);
      return "prevent";
    }
    if (isCutKey(e)) {
      ctx.editing.cut(api);
      return "prevent";
    }
  }
  const cmd = decideEditKey(e, draft ? draft.mode : "ready");
  if (!cmd) return null;
  switch (cmd.type) {
    case "begin":
      beginEdit(ctx, cmd.keep);
      return cmd.preventDefault ? "prevent" : "pass";
    case "commit":
      commitEdit(ctx, cmd.move, cmd.fillSelection);
      return "prevent";
    case "cancel":
      editing.draft.set(null);
      return "prevent";
    case "newline":
      insertNewline(ctx);
      return "prevent";
    case "clear":
      editing.clearRanges(api.sheetId, api.selection().ranges);
      return "prevent";
    case "undo":
      editing.undo();
      return "prevent";
    case "redo":
      editing.redo();
      return "prevent";
  }
}
