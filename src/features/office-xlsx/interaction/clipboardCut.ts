/**
 * Ctrl+X 剪切（设计附录 A.4，批 2）：先走批 1 的 copySelection（写剪贴板、挂 cut=false 的虚线框），
 * 写成功后再把同一个框改成 cut=true；粘贴遇到 cut=true 由批 4 的 onPasteCut 移动。
 * 复制是异步的：等它写完再改，不然它晚到的 cut=false 会盖掉剪切标记。等待期间框已经换了
 * （Esc、又复制了别处）就不改。
 */
import type { XlsxRange } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";
import { copySelection } from "./clipboardCopy";

export async function cutSelection(session: XlsxSessionHandle, api: XlsxGridApi): Promise<boolean> {
  const sel = api.selection();
  const range = sel.ranges[sel.activeRange];
  if (!range || sel.object) return false;
  if (!(await copySelection(session, api))) return false;
  const mark = api.clipboardMark();
  if (!mark || mark.cut || mark.sheetId !== api.sheetId || !sameRange(mark.range, range)) {
    return false;
  }
  api.setClipboardMark({ ...mark, cut: true });
  return true;
}

function sameRange(a: XlsxRange, b: XlsxRange): boolean {
  return a.r0 === b.r0 && a.c0 === b.c0 && a.r1 === b.r1 && a.c1 === b.c1;
}
