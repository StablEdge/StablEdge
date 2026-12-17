/**
 * Canvas 剪贴板入口（设计附录 A.4，批 2）：
 * - Ctrl+V：document 上听 paste，只管落在网格根元素里的（XlsxCellEditor 冒上来的）；根元素在事件时取，
 *   不依赖挂载顺序。正在编辑格子时不管，交给输入框贴字。
 * - 返回 clipboard(command) 给批 3 的右键菜单：copy 走批 1 的 copySelection，cut 走 editing.cut，
 *   paste / pasteValues 先问批 4 的 onPasteCut，再读系统剪贴板（读 HTML 失败退回纯文本）。
 * - 发 op 走 editing.runOps（进撤销、失败出提示）；粘贴区太大 / 越界经 editing.reportError 提示。
 * 只读入口不挂，返回 undefined（菜单里剪贴板项置灰）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

import { tEditor } from "../../i18n/t";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import { copySelection } from "./interaction/clipboardCopy";
import {
  cutPaste,
  valuesPaste,
  type XlsxClipboardData,
  type XlsxGridPaste,
  type XlsxPasteCut,
} from "./interaction/gridPaste";
import { selectionOfRange } from "./polish/fillHandle";
import type { XlsxClipboardCommand } from "./tools/useXlsxTools";
import type { XlsxGridApi } from "./ui/gridTypes";
import type { XlsxEditing } from "./ui/xlsxEditContext";

const MIME_TEXT = "text/plain";
const MIME_HTML = "text/html";

export type XlsxClipboardContext = {
  session: XlsxSessionHandle;
  gridApiRef: RefObject<XlsxGridApi | null>;
  editing: XlsxEditing;
  readOnly: boolean;
  onPasteCut?: XlsxPasteCut;
};

async function readSystemClipboard(valuesOnly: boolean): Promise<XlsxClipboardData> {
  const clipboard = navigator.clipboard;
  if (!valuesOnly && clipboard?.read) {
    try {
      const items = await clipboard.read();
      const item = items[0];
      if (item) {
        const read = async (type: string) =>
          item.types.includes(type) ? (await item.getType(type)).text() : null;
        return { html: await read(MIME_HTML), text: await read(MIME_TEXT) };
      }
    } catch {
      // 有的 WebView 不给读 HTML，退回纯文本
    }
  }
  return { html: null, text: await clipboard.readText() };
}

function runPaste(api: XlsxGridApi, editing: XlsxEditing, paste: XlsxGridPaste): void {
  if (paste.kind === "none") return;
  if (paste.kind === "error") {
    const key =
      paste.reason === "tooLarge"
        ? "office.xlsxCanvas.pasteTooLarge"
        : "office.xlsxCanvas.pasteOutOfBounds";
    editing.reportError(new Error(tEditor(key)));
    return;
  }
  if (paste.ops.length === 0) return;
  const { select } = paste;
  const sheetId = api.sheetId;
  void editing
    .runOps(paste.ops)
    .then(() => {
      // 贴完选中粘贴区（同 Excel）；等待期间切了表就不动
      if (select && api.sheetId === sheetId) {
        api.dispatch({ type: "set", selection: selectionOfRange(select) });
      }
    })
    .catch(() => undefined);
}

export function useXlsxClipboard(
  ctx: XlsxClipboardContext,
): ((command: XlsxClipboardCommand) => void) | undefined {
  const ctxRef = useRef(ctx);
  useLayoutEffect(() => {
    ctxRef.current = ctx;
  });
  const { gridApiRef, readOnly } = ctx;

  /** 剪切搬动优先；不是搬动就按 read() 拿到的内容贴值。 */
  const paste = useCallback(
    (api: XlsxGridApi, read: () => Promise<XlsxClipboardData>, valuesOnly: boolean) => {
      const { editing, onPasteCut } = ctxRef.current;
      const moved = cutPaste(api, onPasteCut);
      if (moved) {
        runPaste(api, editing, moved);
        return;
      }
      read()
        .then((data) => runPaste(api, editing, valuesPaste(api, data, valuesOnly)))
        .catch((error: unknown) => editing.reportError(error));
    },
    [],
  );

  useEffect(() => {
    if (readOnly) return undefined;
    const onPaste = (event: ClipboardEvent) => {
      const api = gridApiRef.current;
      const root = api?.rootElement();
      if (!api || !root || !(event.target instanceof Node) || !root.contains(event.target)) return;
      if (ctxRef.current.editing.draft.get() !== null) return;
      event.preventDefault();
      const data = event.clipboardData;
      const snapshot: XlsxClipboardData = {
        html: data?.getData(MIME_HTML) || null,
        text: data?.getData(MIME_TEXT) || null,
      };
      paste(api, async () => snapshot, false);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, [gridApiRef, paste, readOnly]);

  const clipboard = useCallback(
    (command: XlsxClipboardCommand) => {
      const api = gridApiRef.current;
      if (!api) return;
      const { session, editing } = ctxRef.current;
      if (command === "copy") void copySelection(session, api);
      else if (command === "cut") editing.cut(api);
      else
        paste(api, () => readSystemClipboard(command === "pasteValues"), command === "pasteValues");
    },
    [gridApiRef, paste],
  );

  return readOnly ? undefined : clipboard;
}
