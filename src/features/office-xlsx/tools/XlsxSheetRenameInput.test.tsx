// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sheetNameError } from "./sheetNames";
import { XLSX_SHEET_RENAME_TEST_ID, XlsxSheetRenameInput } from "./XlsxSheetTabParts";
import type { XlsxSheetActions } from "./useXlsxSheetActions";

/** 只用到改名的三个方法；别的表叫 Sheet2。 */
function fakeActions() {
  return {
    renameError: (_id: string, name: string) => sheetNameError(name, ["Sheet2"]),
    commitRename: vi.fn(() => null),
    cancelRename: vi.fn(),
  } as unknown as XlsxSheetActions;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("XlsxSheetRenameInput 报错气泡", () => {
  it("重名时弹出 role=alert 的气泡，挂在弹层壳里（不手写 absolute 定位）；改对了收起", () => {
    const { container } = render(
      <XlsxSheetRenameInput sheetId="s1" initial="Sheet1" actions={fakeActions()} />,
    );
    expect(screen.queryByRole("alert")).toBeNull();

    const input = screen.getByTestId(XLSX_SHEET_RENAME_TEST_ID);
    fireEvent.change(input, { target: { value: "sheet2" } });
    const alert = screen.getByRole("alert");
    // 经 OverlayShell portal 到 body，不在标签条自己的 DOM 里
    expect(container.contains(alert)).toBe(false);
    expect(alert.closest("[role='tooltip']")).not.toBeNull();

    fireEvent.change(input, { target: { value: "Sheet3" } });
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
