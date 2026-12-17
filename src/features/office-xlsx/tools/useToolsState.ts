/**
 * useXlsxTools 的状态零件：当前表的布局（行高列宽、冻结、隐藏）、浮层状态和提示、网格 api。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { XlsxSheetLayout } from "../../../generated/commands";
import type { XlsxSessionHandle } from "../data/xlsxSessionClient";
import type { XlsxGridApi } from "../ui/gridTypes";
import { XLSX_TOOLS_LAYER_EMPTY, type XlsxToolsLayerState } from "./XlsxToolsLayer";

/** 布局随表切换重读；reload 在每次编辑成功后调。enabled 为 false（只读入口不挂工具）时不取。 */
export function useSheetLayout(session: XlsxSessionHandle, sheetId: string, enabled: boolean) {
  const [layout, setLayout] = useState<XlsxSheetLayout | null>(null);
  const reload = useCallback(() => {
    if (!enabled) return undefined;
    let alive = true;
    session.layout(sheetId).then(
      (next) => alive && setLayout(next),
      () => alive && setLayout(null),
    );
    return () => {
      alive = false;
    };
  }, [session, sheetId, enabled]);
  useEffect(() => reload(), [reload]);
  return { layout, reload };
}

export function useToolsLayerState() {
  const [layer, setLayer] = useState<XlsxToolsLayerState>(XLSX_TOOLS_LAYER_EMPTY);
  const noticeSeq = useRef(0);
  const patchLayer = useCallback(
    (patch: Partial<XlsxToolsLayerState>) => setLayer((prev) => ({ ...prev, ...patch })),
    [],
  );
  const closePart = useCallback(
    (part: keyof XlsxToolsLayerState) => patchLayer({ [part]: null }),
    [patchLayer],
  );
  const showNotice = useCallback(
    (tone: "info" | "error", key: string, params?: Record<string, string | number>) => {
      noticeSeq.current += 1;
      patchLayer({ notice: { id: noticeSeq.current, tone, key, params } });
    },
    [patchLayer],
  );
  return { layer, patchLayer, closePart, showNotice };
}

/** 网格在子组件的 effect 里交出 api，父组件的 effect 一定在它之后，这里每次渲染后对一下。 */
export function useGridApi(gridApiRef: RefObject<XlsxGridApi | null>): XlsxGridApi | null {
  const [api, setApi] = useState<XlsxGridApi | null>(null);
  useEffect(() => setApi(gridApiRef.current));
  return api;
}
