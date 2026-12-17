// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { XlsxQuery, XlsxQueryResult, XlsxSessionOpenResult } from "../../generated/commands";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";
import type { XlsxGridApi } from "./ui/gridTypes";
import { useXlsxFilter } from "./useXlsxFilter";

type DropdownProps = { values: string[]; onApply(allowed: Set<string> | null): void };

function setup() {
  const reopen = new Set<(open: XlsxSessionOpenResult) => void>();
  const layoutListeners = new Set<(sheetIds: readonly string[]) => void>();
  const query = vi.fn(async (q: XlsxQuery): Promise<XlsxQueryResult> => {
    if (q.kind === "filterValues") {
      return {
        kind: "filterValues",
        values: [
          { text: "a", count: 2 },
          { text: "", count: 1 },
        ],
        truncated: false,
      };
    }
    return { kind: "filterRows", visibleRows: [{ start: 0, end: 2 }] } as XlsxQueryResult;
  });
  const session = {
    query,
    layout: vi.fn(async () => ({})),
    onLayoutInvalidate: (listener: (sheetIds: readonly string[]) => void) => {
      layoutListeners.add(listener);
      return () => layoutListeners.delete(listener);
    },
    onReopen: (listener: (open: XlsxSessionOpenResult) => void) => {
      reopen.add(listener);
      return () => reopen.delete(listener);
    },
  } as unknown as XlsxSessionHandle;
  const setRowVisibility = vi.fn();
  const api = { rootElement: () => null, setRowVisibility } as unknown as XlsxGridApi;
  const gridApiRef = { current: api };
  const hook = renderHook(({ sheetId }) => useXlsxFilter(session, sheetId, gridApiRef), {
    initialProps: { sheetId: "1" },
  });
  const invalidate = (sheetIds: string[]) =>
    layoutListeners.forEach((listener) => listener(sheetIds));
  return { hook, query, setRowVisibility, reopen, invalidate };
}

function dropdownOf(node: ReactNode): ReactElement<DropdownProps> | null {
  const children = (node as ReactElement<{ children: ReactNode[] }>).props.children;
  return (children[0] as ReactElement<DropdownProps> | null) ?? null;
}

describe("useXlsxFilter", () => {
  it("编辑后本表布局重取：按当前条件重算可见行；别的表、没筛选时不动", async () => {
    const { hook, query, setRowVisibility, invalidate } = setup();
    act(() => invalidate(["1"]));
    expect(query).not.toHaveBeenCalled();

    act(() => hook.result.current.gridProps.onFilterButton(1, { x: 0, y: 0, w: 10, h: 10 }));
    await waitFor(() =>
      expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).not.toBeNull(),
    );
    act(() =>
      dropdownOf(hook.result.current.gridProps.renderOverlay())!.props.onApply(new Set(["a"])),
    );
    await waitFor(() => expect(setRowVisibility).toHaveBeenCalledTimes(1));

    act(() => invalidate(["2"]));
    act(() => invalidate(["1"]));
    await waitFor(() => expect(setRowVisibility).toHaveBeenCalledTimes(2));
    expect(query).toHaveBeenLastCalledWith({
      kind: "filterRows",
      sheetId: "1",
      filters: [{ col: 1, values: ["a"], blanks: false }],
    });
  });

  it("点按钮取去重值弹下拉；应用后按 filterRows 的结果设可见行；全选等于取消", async () => {
    const { hook, query, setRowVisibility } = setup();
    act(() => hook.result.current.gridProps.onFilterButton(2, { x: 10, y: 0, w: 60, h: 20 }));
    await waitFor(() =>
      expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).not.toBeNull(),
    );
    const dropdown = dropdownOf(hook.result.current.gridProps.renderOverlay())!;
    expect(dropdown.props.values).toEqual(["a", ""]);
    expect(query).toHaveBeenCalledWith({ kind: "filterValues", sheetId: "1", col: 2, limit: 1000 });

    act(() => dropdown.props.onApply(new Set([""])));
    await waitFor(() => expect(setRowVisibility).toHaveBeenCalledWith([{ start: 0, end: 2 }]));
    expect(query).toHaveBeenLastCalledWith({
      kind: "filterRows",
      sheetId: "1",
      filters: [{ col: 2, values: [], blanks: true }],
    });
    expect([...hook.result.current.activeCols]).toEqual([2]);

    act(() => dropdown.props.onApply(null));
    expect(setRowVisibility).toHaveBeenLastCalledWith(null);
    expect(hook.result.current.activeCols.size).toBe(0);
  });

  it("切表、会话重开都清掉筛选状态", async () => {
    const { hook, reopen } = setup();
    act(() => hook.result.current.gridProps.onFilterButton(0, { x: 0, y: 0, w: 10, h: 10 }));
    await waitFor(() =>
      expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).not.toBeNull(),
    );
    act(() =>
      dropdownOf(hook.result.current.gridProps.renderOverlay())!.props.onApply(new Set(["a"])),
    );
    expect(hook.result.current.activeCols.size).toBe(1);

    hook.rerender({ sheetId: "2" });
    expect(hook.result.current.activeCols.size).toBe(0);
    expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).toBeNull();

    act(() => hook.result.current.gridProps.onFilterButton(0, { x: 0, y: 0, w: 10, h: 10 }));
    await waitFor(() =>
      expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).not.toBeNull(),
    );
    act(() =>
      dropdownOf(hook.result.current.gridProps.renderOverlay())!.props.onApply(new Set(["a"])),
    );
    act(() => reopen.forEach((listener) => listener({} as XlsxSessionOpenResult)));
    expect(hook.result.current.activeCols.size).toBe(0);
  });

  it("visibleRows 跟着网格可见行走：应用后是 filterRows 的结果，取消、切表后回到 null", async () => {
    const { hook, setRowVisibility } = setup();
    expect(hook.result.current.visibleRows).toBeNull();
    act(() => hook.result.current.gridProps.onFilterButton(0, { x: 0, y: 0, w: 10, h: 10 }));
    await waitFor(() =>
      expect(dropdownOf(hook.result.current.gridProps.renderOverlay())).not.toBeNull(),
    );
    const dropdown = dropdownOf(hook.result.current.gridProps.renderOverlay())!;
    act(() => dropdown.props.onApply(new Set(["a"])));
    await waitFor(() => expect(hook.result.current.visibleRows).toEqual([{ start: 0, end: 2 }]));
    expect(setRowVisibility).toHaveBeenLastCalledWith([{ start: 0, end: 2 }]);

    act(() => dropdown.props.onApply(null));
    expect(hook.result.current.visibleRows).toBeNull();

    act(() => dropdown.props.onApply(new Set(["a"])));
    await waitFor(() => expect(hook.result.current.visibleRows).not.toBeNull());
    hook.rerender({ sheetId: "2" });
    expect(hook.result.current.visibleRows).toBeNull();
  });
});
