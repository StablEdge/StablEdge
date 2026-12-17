/**
 * Canvas 版筛选交互（设计 10「筛选」，批 2）：网格回调 onFilterButton → worker filterValues 取去重值 →
 * 弹 XlsxFilterDropdown → 应用后 worker filterRows 算可见行区间 → api.setRowVisibility。
 * - 筛选只是视图：只读入口也能用，不进撤销、不保存、不标未保存。
 * - 状态只管当前表：切表、会话重开（网格按新布局重建几何、可见行映射随之清空）时一并清掉，
 *   和旧 DOM 网格切表即清的行为一致。
 * - 编辑后布局重取（onLayoutInvalidate，网格重建几何会丢可见行）：按当前条件重算一遍；等同一个 layout 承诺
 *   （句柄缓存，网格先挂的 then 先跑、先建几何）之后再 setRowVisibility。
 * - 请求带序号：慢回包落在切表或下一次筛选之后就丢掉。
 * - 下拉和失败提示经网格的 renderOverlay 挂载；以后横幅也要用 renderOverlay 时在 XlsxCanvasSheetView 里合并。
 * - 去重值超过 XLSX_FILTER_VALUE_LIMIT 个时只列前面的（搜索框后补）；这时只勾一部分会隐藏没列出的值。
 * - visibleRows：网格当前显示的可见行区间（0 基、两端包含），和 setRowVisibility 同步更新，没有筛选时 null；
 *   底栏选区统计据此不计筛掉的行（批 3，0.4.5.x）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import type { XlsxSpan } from "../../generated/commands";

import { tEditor } from "../../i18n/t";
import {
  NO_FILTERS,
  XLSX_FILTER_VALUE_LIMIT,
  hasFilters,
  toQueryFilters,
  withColumnFilter,
  type XlsxColumnFilters,
} from "./data/filterState";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import { XlsxFilterDropdown } from "./ui/XlsxFilterDropdown";
import type { XlsxGridApi, XlsxRect } from "./ui/gridTypes";

/** 筛选失败提示停留时间。 */
const FILTER_ERROR_MS = 4000;
/** 下拉在按钮下方留的空隙（同旧网格）。 */
const DROPDOWN_GAP_PX = 4;

type Anchor = { x: number; y: number };
type OpenPanel = Anchor & { col: number; values: string[] };
type FilterError = Anchor & { text: string };

export type XlsxFilterController = {
  /** 直接展开到 XlsxCanvasGrid：筛选按钮回调，下拉和失败提示经 renderOverlay 挂上去（DropdownShell 自己定位）。 */
  gridProps: {
    onFilterButton: (col: number, rect: XlsxRect) => void;
    renderOverlay: () => ReactNode;
  };
  /** 当前表筛了哪些列（给网格画按钮的激活态）。 */
  activeCols: ReadonlySet<number>;
  /** 网格当前的可见行区间（0 基、两端包含）；没有生效的筛选时 null。 */
  visibleRows: XlsxSpan[] | null;
};

export function useXlsxFilter(
  session: XlsxSessionHandle,
  sheetId: string,
  gridApiRef: RefObject<XlsxGridApi | null>,
): XlsxFilterController {
  const [filters, setFiltersState] = useState<XlsxColumnFilters>(NO_FILTERS);
  const [panel, setPanel] = useState<OpenPanel | null>(null);
  const [error, setError] = useState<FilterError | null>(null);
  const [visibleRows, setVisibleRows] = useState<XlsxSpan[] | null>(null);
  /** 去重值请求和可见行请求各自的序号：布局重取后的重算不被点按钮打断。 */
  const seq = useRef(0);
  const rowsSeq = useRef(0);
  const filtersRef = useRef<XlsxColumnFilters>(NO_FILTERS);
  /** 最近一次点的筛选按钮位置，失败提示显示在这里。 */
  const lastAnchor = useRef<Anchor>({ x: 0, y: 0 });

  const setFilters = useCallback((next: XlsxColumnFilters) => {
    filtersRef.current = next;
    setFiltersState(next);
  }, []);

  const reset = useCallback(() => {
    seq.current += 1;
    rowsSeq.current += 1;
    setFilters(NO_FILTERS);
    setVisibleRows(null);
    setPanel(null);
  }, [setFilters]);

  useEffect(() => {
    reset();
  }, [reset, sheetId]);
  useEffect(() => session.onReopen(() => reset()), [reset, session]);

  const fail = useCallback((cause: unknown) => {
    const detail = cause instanceof Error ? cause.message : String(cause);
    setError({
      text: tEditor("office.xlsxCanvas.filterFailed", { detail }),
      ...lastAnchor.current,
    });
  }, []);

  useEffect(() => {
    if (!error) return undefined;
    const timer = setTimeout(() => setError(null), FILTER_ERROR_MS);
    return () => clearTimeout(timer);
  }, [error]);

  const onFilterButton = useCallback(
    (col: number, rect: XlsxRect) => {
      const box = gridApiRef.current?.rootElement()?.getBoundingClientRect();
      const x = (box?.left ?? 0) + rect.x;
      const y = (box?.top ?? 0) + rect.y + rect.h + DROPDOWN_GAP_PX;
      lastAnchor.current = { x, y };
      seq.current += 1;
      const mine = seq.current;
      setPanel(null);
      session
        .query({ kind: "filterValues", sheetId, col, limit: XLSX_FILTER_VALUE_LIMIT })
        .then((result) => {
          if (mine !== seq.current || result.kind !== "filterValues") return;
          setPanel({ col, values: result.values.map((value) => value.text), x, y });
        })
        .catch((cause: unknown) => {
          if (mine === seq.current) fail(cause);
        });
    },
    [fail, gridApiRef, session, sheetId],
  );

  /** 按 next 算可见行并交给网格；过期的回包和失败都不报，当前这次失败交 onError。 */
  const showRows = useCallback(
    (next: XlsxColumnFilters, onError: (cause: unknown) => void) => {
      rowsSeq.current += 1;
      const mine = rowsSeq.current;
      if (!hasFilters(next)) {
        gridApiRef.current?.setRowVisibility(null);
        setVisibleRows(null);
        return;
      }
      session
        .query({ kind: "filterRows", sheetId, filters: toQueryFilters(next) })
        .then(async (result) => {
          await session.layout(sheetId);
          if (mine !== rowsSeq.current || result.kind !== "filterRows") return;
          gridApiRef.current?.setRowVisibility(result.visibleRows);
          setVisibleRows(result.visibleRows);
        })
        .catch((cause: unknown) => {
          if (mine === rowsSeq.current) onError(cause);
        });
    },
    [gridApiRef, session, sheetId],
  );

  useEffect(
    () =>
      session.onLayoutInvalidate((sheetIds) => {
        if (sheetIds.includes(sheetId) && hasFilters(filtersRef.current)) {
          showRows(filtersRef.current, fail);
        }
      }),
    [fail, session, sheetId, showRows],
  );

  const apply = useCallback(
    (col: number, allowed: Set<string> | null) => {
      const previous = filtersRef.current;
      const next = withColumnFilter(previous, col, allowed);
      setFilters(next);
      showRows(next, (cause) => {
        setFilters(previous);
        fail(cause);
      });
    },
    [fail, setFilters, showRows],
  );

  const overlay = (
    <>
      {panel ? (
        <XlsxFilterDropdown
          values={panel.values}
          selected={(filters.get(panel.col) as Set<string> | undefined) ?? null}
          anchor={{ x: panel.x, y: panel.y }}
          onApply={(allowed) => apply(panel.col, allowed)}
          onClose={() => setPanel(null)}
        />
      ) : null}
      {error ? (
        <div
          role="alert"
          className="fixed z-50 max-w-80 rounded-md border border-line bg-surface px-2 py-1 text-caption text-warning shadow-lg"
          style={{ left: error.x, top: error.y }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setError(null)}
        >
          {error.text}
        </div>
      ) : null}
    </>
  );

  const activeCols = useMemo(() => new Set(filters.keys()), [filters]);
  return { gridProps: { onFilterButton, renderOverlay: () => overlay }, activeCols, visibleRows };
}
