import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n, tEditor } from "../../../i18n";
import {
  XLSX_CONFLICT_LIST_LIMIT,
  XlsxChangeBanner,
  type XlsxConflictCell,
} from "./XlsxChangeBanner";

const conflict = (i: number): XlsxConflictCell => ({
  sheetId: "1",
  sheetName: "汇总",
  cell: `B${i + 2}`,
  mine: `${i}`,
  theirs: "",
});

function setup(state: Parameters<typeof XlsxChangeBanner>[0]["state"]) {
  const handlers = {
    onMerge: vi.fn(),
    onDiscard: vi.fn(),
    onDismiss: vi.fn(),
    onGotoCell: vi.fn(),
  };
  render(<XlsxChangeBanner state={state} {...handlers} />);
  return handlers;
}

beforeEach(async () => {
  await initI18n("zh-CN");
});

describe("XlsxChangeBanner", () => {
  it("没状态不渲染", () => {
    setup(null);
    expect(screen.queryByTestId("xlsx-change-banner")).toBeNull();
  });

  it("Agent 改了文件：报未保存处数，可合并或放弃；不知道改了几格就不写", () => {
    const h = setup({ kind: "changed", pending: 3, agentCells: null, conflicts: [] });
    expect(screen.getByRole("status").textContent).toContain(
      tEditor("office.xlsxEdit.banner.changed", { count: 3 }),
    );
    expect(
      screen.queryByText(tEditor("office.xlsxEdit.banner.viewConflicts", { count: 0 })),
    ).toBeNull();
    fireEvent.click(screen.getByText(tEditor("office.xlsxEdit.banner.merge")));
    fireEvent.click(screen.getByText(tEditor("office.xlsxEdit.banner.discard")));
    expect(h.onMerge).toHaveBeenCalledOnce();
    expect(h.onDiscard).toHaveBeenCalledOnce();
  });

  it("合并前就知道的冲突：报 Agent 改的格数，三个按钮按设计稿顺序", () => {
    setup({ kind: "changed", pending: 3, agentCells: 5, conflicts: [conflict(0)] });
    expect(screen.getByRole("status").textContent).toContain(
      tEditor("office.xlsxEdit.banner.changedCells", { cells: 5, count: 3 }),
    );
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      tEditor("office.xlsxEdit.banner.viewConflicts", { count: 1 }),
      tEditor("office.xlsxEdit.banner.discard"),
      tEditor("office.xlsxEdit.banner.merge"),
    ]);
  });

  it("合并中没有按钮", () => {
    setup({ kind: "merging" });
    expect(screen.getByRole("status").textContent).toContain(
      tEditor("office.xlsxEdit.banner.merging"),
    );
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("有冲突：展开列表、点地址跳格，超出上限只给数字", () => {
    const conflicts = Array.from({ length: XLSX_CONFLICT_LIST_LIMIT + 2 }, (_, i) => conflict(i));
    const h = setup({ kind: "merged", conflicts });
    fireEvent.click(
      screen.getByText(
        tEditor("office.xlsxEdit.banner.viewConflicts", { count: conflicts.length }),
      ),
    );
    fireEvent.click(screen.getByText("汇总!B2"));
    expect(h.onGotoCell).toHaveBeenCalledWith(conflicts[0]);
    expect(
      screen.getAllByText(
        tEditor("office.xlsxEdit.banner.conflictTheirs", {
          value: tEditor("office.xlsxEdit.banner.conflictEmpty"),
        }),
      ).length,
    ).toBe(XLSX_CONFLICT_LIST_LIMIT);
    expect(
      screen.getByText(tEditor("office.xlsxEdit.banner.conflictMore", { count: 2 })),
    ).toBeTruthy();
    fireEvent.click(screen.getByLabelText(tEditor("office.xlsxEdit.banner.dismiss")));
    expect(h.onDismiss).toHaveBeenCalledOnce();
  });

  it("合并失败可重试", () => {
    const h = setup({ kind: "failed", detail: "会话已失效" });
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByText(tEditor("office.xlsxEdit.banner.retry")));
    expect(h.onMerge).toHaveBeenCalledOnce();
  });
});
