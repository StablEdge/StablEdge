/**
 * 工作表新建 / 改名 / 删除（稿 7、8、10）：校验在前端做（sheetNames），改动经 sendOps 发 op。
 * - 新建：末尾追加「Sheet{n}」，等表清单里出现它再切过去。
 * - 删除：只剩一张可见表时不能删；表里有内容（值、图表、图片）才确认，空表直接删；
 *   删的是当前表时，成功后切到它右边（没有就左边）那张。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OfficeOp, XlsxSheetMeta } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import { nextSheetName, sheetNameError, type XlsxSheetNameError } from "./sheetNames";
import { addSheetOp, deleteSheetOp, renameSheetOp } from "./toolOps";
import type { XlsxConfirmState } from "./XlsxConfirmDialog";

/** 读不到时按「有内容」处理，宁可多问一次。 */
export async function sheetHasContent(
  session: XlsxSessionHandle,
  sheetId: string,
): Promise<boolean> {
  try {
    const layout = await session.layout(sheetId);
    if (layout.objects.length > 0) return true;
    if (layout.rowCount <= 0 || layout.colCount <= 0) return false;
    const range = { r0: 0, c0: 0, r1: layout.rowCount - 1, c1: layout.colCount - 1 };
    const stats = await session.query({ kind: "stats", sheetId, ranges: [range] });
    return stats.kind !== "stats" || stats.count > 0;
  } catch {
    return true;
  }
}

export function visibleSheets(sheets: readonly XlsxSheetMeta[]): XlsxSheetMeta[] {
  return sheets.filter((s) => s.visibility === "visible");
}

/** 删掉 sheetId 后该切到哪张（右边优先）。 */
export function neighborSheet(sheets: readonly XlsxSheetMeta[], sheetId: string): string | null {
  const visible = visibleSheets(sheets);
  const index = visible.findIndex((s) => s.sheetId === sheetId);
  if (index < 0) return null;
  return (visible[index + 1] ?? visible[index - 1])?.sheetId ?? null;
}

export type XlsxSheetActions = ReturnType<typeof useXlsxSheetActions>;

export function useXlsxSheetActions({
  session,
  sheets,
  activeSheetId,
  onSelect,
  editable,
  sendOps,
}: {
  session: XlsxSessionHandle;
  sheets: readonly XlsxSheetMeta[];
  activeSheetId: string;
  onSelect: (sheetId: string) => void;
  editable: boolean;
  sendOps: (ops: OfficeOp[]) => Promise<boolean>;
}) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<XlsxConfirmState | null>(null);
  const pendingSelect = useRef<string | null>(null);

  // 新建的表出现在清单里了就切过去（op 只给名字，sheetId 要等清单刷新）。
  useEffect(() => {
    const name = pendingSelect.current;
    const added = name ? sheets.find((s) => s.name === name) : undefined;
    if (!added) return;
    pendingSelect.current = null;
    onSelect(added.sheetId);
  }, [sheets, onSelect]);

  const add = useCallback(() => {
    if (!editable) return;
    const name = nextSheetName(sheets.map((s) => s.name));
    pendingSelect.current = name;
    void sendOps([addSheetOp(name)]).then((ok) => {
      if (!ok) pendingSelect.current = null;
    });
  }, [editable, sendOps, sheets]);

  const startRename = useCallback(
    (sheetId: string) => {
      if (editable) setRenaming(sheetId);
    },
    [editable],
  );
  const cancelRename = useCallback(() => setRenaming(null), []);

  /** 校验用：同名不算错（名字没变就直接收起）。 */
  const renameError = useCallback(
    (sheetId: string, name: string): XlsxSheetNameError | null =>
      sheetNameError(
        name,
        sheets.filter((s) => s.sheetId !== sheetId).map((s) => s.name),
      ),
    [sheets],
  );

  /** 不合法返回原因、不收起输入框（Enter 不提交）。 */
  const commitRename = useCallback(
    (sheetId: string, name: string): XlsxSheetNameError | null => {
      const error = renameError(sheetId, name);
      if (error) return error;
      setRenaming(null);
      const old = sheets.find((s) => s.sheetId === sheetId)?.name;
      if (old !== name) void sendOps([renameSheetOp(sheetId, name)]);
      return null;
    },
    [renameError, sendOps, sheets],
  );

  const canDelete = editable && visibleSheets(sheets).length > 1;
  const doDelete = useCallback(
    (sheetId: string) => {
      const next = sheetId === activeSheetId ? neighborSheet(sheets, sheetId) : null;
      void sendOps([deleteSheetOp(sheetId)]).then((ok) => {
        if (ok && next) onSelect(next);
      });
    },
    [activeSheetId, onSelect, sendOps, sheets],
  );
  const remove = useCallback(
    (sheetId: string) => {
      if (!canDelete) return;
      const name = sheets.find((s) => s.sheetId === sheetId)?.name ?? "";
      void sheetHasContent(session, sheetId).then((has) => {
        if (!has) {
          doDelete(sheetId);
          return;
        }
        setConfirm({
          titleKey: "office.xlsxTools.sheet.deleteConfirm.title",
          bodyKeys: [
            "office.xlsxTools.sheet.deleteConfirm.body",
            "office.xlsxTools.sheet.deleteConfirm.undo",
          ],
          confirmKey: "office.xlsxTools.sheet.deleteConfirm.ok",
          params: { name },
          danger: true,
          onConfirm: () => doDelete(sheetId),
        });
      });
    },
    [canDelete, doDelete, session, sheets],
  );

  return {
    editable,
    renaming,
    startRename,
    cancelRename,
    renameError,
    commitRename,
    add,
    canDelete,
    remove,
    confirm,
    closeConfirm: () => setConfirm(null),
  };
}
