/**
 * 工具栏要的「当前选区 + 样式」：每帧画完后看一眼选区和取样格子的样式号，变了才更新。
 * 样式号只追加不改（批 2 的 newStyles），所以「样式号没变」就等于样式没变。
 */
import { useEffect, useState } from "react";
import type { XlsxCellStyle, XlsxDefaultFont, XlsxRange } from "../../../generated/commands";
import { BLOCK_PENDING } from "../data/blockCacheTypes";
import type { XlsxCellPos } from "../interaction/selectionTypes";
import type { XlsxGridApi } from "../ui/gridTypes";
import { activeRangeOf } from "./toolActions";
import {
  sampleCells,
  toolbarStyleOf,
  XLSX_TOOLBAR_SAMPLE_CELLS,
  type XlsxToolbarStyle,
} from "./toolbarModel";

export type XlsxToolbarSnapshot = {
  range: XlsxRange;
  ranges: readonly XlsxRange[];
  active: XlsxCellPos;
  style: XlsxToolbarStyle;
};

function styleIdsOf(api: XlsxGridApi, range: XlsxRange, active: XlsxCellPos): number[] {
  const ids = new Set<number>();
  for (const pos of sampleCells(range, active, XLSX_TOOLBAR_SAMPLE_CELLS)) {
    const cell = api.cellAt(pos);
    if (cell === BLOCK_PENDING) continue;
    ids.add(cell ? cell.s : 0);
  }
  if (ids.size === 0) ids.add(0);
  return [...ids].sort((a, b) => a - b);
}

export function useToolbarSnapshot(
  api: XlsxGridApi | null,
  defaults: XlsxDefaultFont,
): XlsxToolbarSnapshot | null {
  const [snapshot, setSnapshot] = useState<{ key: string; value: XlsxToolbarSnapshot } | null>(
    null,
  );
  useEffect(() => {
    if (!api) return undefined;
    const read = () => {
      const selection = api.selection();
      const range = activeRangeOf(selection);
      const { active } = selection;
      const ids = styleIdsOf(api, range, active);
      const key = JSON.stringify([selection.ranges, active, ids]);
      setSnapshot((prev) => {
        if (prev?.key === key) return prev;
        const styles: XlsxCellStyle[] = ids.map((id) => api.styleOf(id));
        return {
          key,
          value: {
            range,
            ranges: selection.ranges,
            active,
            style: toolbarStyleOf(styles, defaults),
          },
        };
      });
    };
    read();
    return api.onFrame(read);
  }, [api, defaults]);
  return snapshot?.value ?? null;
}
