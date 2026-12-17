/**
 * Ctrl+C 复制格子（设计附录 A.4，批 1）：网格根元素上听 copy 事件（从 XlsxCellEditor 冒上来），
 * 输入框里有文字（正在编辑）时不管，交给浏览器复制选中的字。
 * 取数走 worker query{kind:"rangeText"}（含草稿、套过数字格式），异步写剪贴板（TSV + HTML 两份，照 Excel），
 * 写成功后挂复制虚线框（setClipboardMark）；Esc 清虚线框见 gridKeys。剪切归批 2。
 */
import { logger } from "../../../platform/log";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";

const MIME_TEXT = "text/plain";
const MIME_HTML = "text/html";

function isEditingText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement)) return false;
  return target.value !== "" || target.selectionStart !== target.selectionEnd;
}

async function writeClipboard(tsv: string, html: string): Promise<void> {
  const clipboard = navigator.clipboard;
  if (typeof ClipboardItem !== "undefined" && clipboard?.write) {
    try {
      await clipboard.write([
        new ClipboardItem({
          [MIME_TEXT]: new Blob([tsv], { type: MIME_TEXT }),
          [MIME_HTML]: new Blob([html], { type: MIME_HTML }),
        }),
      ]);
      return;
    } catch {
      // 有的 WebView 不收 text/html，退回只写文本
    }
  }
  await clipboard.writeText(tsv);
}

export async function copySelection(
  session: XlsxSessionHandle,
  api: XlsxGridApi,
): Promise<boolean> {
  const sel = api.selection();
  const range = sel.ranges[sel.activeRange];
  if (!range || sel.object) return false;
  try {
    const result = await session.query({
      kind: "rangeText",
      sheetId: api.sheetId,
      ranges: [range],
    });
    if (result.kind !== "rangeText") return false;
    await writeClipboard(result.tsv, result.html);
    api.setClipboardMark({ sheetId: api.sheetId, range, cut: false });
    return true;
  } catch (error) {
    logger.warn(`Excel 复制失败: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** 挂到网格根元素；返回解绑函数。 */
export function attachGridCopy(
  root: HTMLElement,
  session: XlsxSessionHandle,
  api: () => XlsxGridApi | null,
): () => void {
  const onCopy = (event: ClipboardEvent) => {
    const current = api();
    if (!current || isEditingText(event.target)) return;
    event.preventDefault();
    void copySelection(session, current);
  };
  root.addEventListener("copy", onCopy);
  return () => root.removeEventListener("copy", onCopy);
}
