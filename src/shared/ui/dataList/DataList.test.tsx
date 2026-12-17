import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DATA_LIST_CLASS, DATA_LIST_ROW_CLASS, DataList, DataListRow } from ".";

describe("DataList", () => {
  it("外壳是带分隔线的 ul，透传属性并追加类名", () => {
    render(
      <DataList aria-label="list" data-testid="shell" className="mt-2">
        <DataListRow>row</DataListRow>
      </DataList>,
    );
    const shell = screen.getByTestId("shell");
    expect(shell.tagName).toBe("UL");
    expect(shell.className).toBe(`${DATA_LIST_CLASS} mt-2`);
    expect(shell).toHaveAttribute("aria-label", "list");
  });

  it("不给类名时只用默认外壳样式", () => {
    render(
      <DataList data-testid="shell">
        <DataListRow>row</DataListRow>
      </DataList>,
    );
    expect(screen.getByTestId("shell").className).toBe(DATA_LIST_CLASS);
  });
});

describe("DataListRow", () => {
  it("给了 onActivate 时主区域是按钮，点击触发；附加槽点击不触发", () => {
    const onActivate = vi.fn();
    const onTrailing = vi.fn();
    render(
      <DataList>
        <DataListRow
          data-testid="row"
          onActivate={onActivate}
          activateLabel="open row"
          trailing={
            <button type="button" onClick={onTrailing}>
              extra
            </button>
          }
        >
          main
        </DataListRow>
      </DataList>,
    );
    const row = screen.getByTestId("row");
    expect(row.tagName).toBe("LI");
    expect(row.className).toBe(DATA_LIST_ROW_CLASS);
    fireEvent.click(screen.getByRole("button", { name: "open row" }));
    expect(onActivate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "extra" }));
    expect(onTrailing).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("没有 onActivate 时主区域是静态容器，没有按钮", () => {
    render(
      <DataList>
        <DataListRow>static</DataListRow>
      </DataList>,
    );
    expect(screen.getByText("static")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
