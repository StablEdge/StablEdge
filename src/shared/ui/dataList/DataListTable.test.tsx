/** dataList 的表格能力：表头 / 单元格、选中态、浮层附加槽；不传新 props 时与原来一致。 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  DATA_LIST_CLASS,
  DATA_LIST_HEADER_CLASS,
  DATA_LIST_ROW_CLASS,
  DATA_LIST_ROW_MAIN_CLASS,
  DATA_LIST_ROW_SELECTED_CLASS,
  DATA_LIST_SECTION_HEAD_CLASS,
  DATA_LIST_TITLE_TEXT_CLASS,
  DATA_LIST_TRAILING_OVERLAY_BG_CLASS,
  DataList,
  DataListCell,
  DataListHeader,
  DataListRow,
  dataListCellClass,
} from ".";

describe("DataList 新增可选 props 的默认值", () => {
  it("不传 selected / activateProps / trailingPlacement 时 DOM 与原来完全一样", () => {
    const { container } = render(
      <DataList data-testid="shell">
        <DataListRow data-testid="row" onActivate={vi.fn()} activateLabel="open" trailing={<i />}>
          main
        </DataListRow>
      </DataList>,
    );
    expect(screen.getByTestId("shell").className).toBe(DATA_LIST_CLASS);
    const row = screen.getByTestId("row");
    expect(row.className).toBe(DATA_LIST_ROW_CLASS);
    expect(row.children).toHaveLength(2);
    const main = screen.getByRole("button", { name: "open" });
    expect(main.className).toBe(DATA_LIST_ROW_MAIN_CLASS);
    expect(main.parentElement).toBe(row);
    expect(container.querySelector("[data-trailing]")).toBeNull();
  });

  it("基础常量值不变（同 MCP 行：px-4 py-list-row、悬停 hover:bg-surface-hover）", () => {
    expect(DATA_LIST_CLASS).toBe(
      "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-elevated",
    );
    expect(DATA_LIST_ROW_CLASS).toBe(
      "flex items-center gap-3 px-4 py-list-row transition-colors hover:bg-surface-hover",
    );
    expect(DATA_LIST_ROW_MAIN_CLASS).toBe("flex min-w-0 flex-1 items-center gap-3 text-left");
  });

  it("selected / overlay 只在基础 class 后追加，不替换", () => {
    render(
      <DataListRow
        data-testid="row"
        selected
        onActivate={vi.fn()}
        activateLabel="open"
        trailingPlacement="overlay"
        trailing={<i />}
      >
        main
      </DataListRow>,
    );
    expect(screen.getByTestId("row").className.startsWith(`${DATA_LIST_ROW_CLASS} `)).toBe(true);
    const main = screen.getByRole("button", { name: "open" });
    expect(main.className.startsWith(`${DATA_LIST_ROW_MAIN_CLASS} `)).toBe(true);
  });

  it("activateProps 不能覆盖 type / onClick / className", () => {
    const onActivate = vi.fn();
    const sneaky = { type: "submit", className: "x", onClick: vi.fn() } as unknown as Record<
      string,
      string
    >;
    render(
      <DataListRow onActivate={onActivate} activateLabel="open" activateProps={sneaky}>
        main
      </DataListRow>,
    );
    const main = screen.getByRole("button", { name: "open" });
    expect(main).toHaveAttribute("type", "button");
    expect(main.className).toBe(DATA_LIST_ROW_MAIN_CLASS);
    fireEvent.click(main);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });
});

describe("DataList 表格形态", () => {
  it("行用同一套卡片样式，透传按钮属性并显示选中态", () => {
    const onActivate = vi.fn();
    render(
      <DataList data-testid="shell">
        <DataListRow
          data-testid="row"
          selected
          onActivate={onActivate}
          activateProps={{ "data-issue-id": "a", "aria-current": true }}
        >
          main
        </DataListRow>
      </DataList>,
    );
    expect(screen.getByTestId("shell").className).toBe(DATA_LIST_CLASS);
    const row = screen.getByTestId("row");
    expect(row.className).toBe(`${DATA_LIST_ROW_CLASS} ${DATA_LIST_ROW_SELECTED_CLASS}`);
    const main = row.querySelector("[data-issue-id='a']") as HTMLElement;
    expect(main.tagName).toBe("BUTTON");
    expect(main).toHaveAttribute("aria-current", "true");
    expect(main).toHaveAttribute("type", "button");
    fireEvent.click(main);
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it("表头与单元格共用列宽 / 对齐类名", () => {
    render(
      <DataListHeader data-testid="head" aria-hidden>
        <DataListCell grow>title</DataListCell>
        <DataListCell width="w-24" align="end" data-col="due">
          due
        </DataListCell>
      </DataListHeader>,
    );
    const head = screen.getByTestId("head");
    expect(head.className).toBe(DATA_LIST_HEADER_CLASS);
    expect(head.className).toContain("px-4");
    expect(head.className).toContain(DATA_LIST_TITLE_TEXT_CLASS);
    expect(head.className).not.toContain("hover:");
    expect(DATA_LIST_TITLE_TEXT_CLASS).toBe("text-caption font-medium text-fg-muted");
    expect(DATA_LIST_SECTION_HEAD_CLASS).toContain(DATA_LIST_TITLE_TEXT_CLASS);
    const due = head.querySelector("[data-col='due']") as HTMLElement;
    expect(due.className).toBe(dataListCellClass({ width: "w-24", align: "end" }));
    expect(due.className).toContain("text-right");
    expect(head.firstElementChild?.className).toContain("flex-1");
  });
});

describe("DataListRow 浮层附加槽", () => {
  function renderOverlay(selected = false) {
    const onActivate = vi.fn();
    render(
      <DataListRow
        data-testid="row"
        selected={selected}
        onActivate={onActivate}
        activateLabel="open"
        trailingPlacement="overlay"
        trailingClassName="right-0"
        trailing={<button type="button">act</button>}
      >
        main
      </DataListRow>,
    );
    const overlay = screen.getByTestId("row").querySelector("[data-trailing='overlay']");
    if (!(overlay instanceof HTMLElement)) throw new Error("overlay missing");
    return { overlay, onActivate };
  }

  it("平时隐藏，悬停 / 行内聚焦时出现（group-hover / group-focus-within）", () => {
    const { overlay } = renderOverlay();
    expect(screen.getByTestId("row").className).toContain("group relative");
    expect(overlay.className).toContain("opacity-0");
    expect(overlay.className).toContain("group-hover:opacity-100");
    expect(overlay.className).toContain("group-focus-within:opacity-100");
    expect(overlay.className).toContain("right-0");
    expect(DATA_LIST_TRAILING_OVERLAY_BG_CLASS).toBe("bg-surface-hover");
    expect(overlay.className).toContain(DATA_LIST_TRAILING_OVERLAY_BG_CLASS);
    expect(overlay).toHaveAttribute("data-pinned", "false");
  });

  it("焦点进到浮层就钉住，离开才回到隐藏；点浮层不触发 onActivate", () => {
    const { overlay, onActivate } = renderOverlay();
    const act = screen.getByRole("button", { name: "act" });
    fireEvent.focus(act);
    expect(overlay).toHaveAttribute("data-pinned", "true");
    expect(overlay.className).not.toContain(" opacity-0");
    fireEvent.click(act);
    expect(onActivate).not.toHaveBeenCalled();
    fireEvent.blur(act);
    expect(overlay).toHaveAttribute("data-pinned", "false");
  });

  it("浮层里的弹层 / 菜单开着（aria-expanded）时钉住，鼠标移开也不收起", async () => {
    function Menu() {
      const [open, setOpen] = useState(false);
      return (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          menu
        </button>
      );
    }
    render(
      <DataListRow data-testid="row" trailingPlacement="overlay" trailing={<Menu />}>
        main
      </DataListRow>,
    );
    const overlay = screen.getByTestId("row").querySelector("[data-trailing]") as HTMLElement;
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    await waitFor(() => expect(overlay).toHaveAttribute("data-pinned", "true"));
    fireEvent.mouseLeave(screen.getByTestId("row"));
    expect(overlay).toHaveAttribute("data-pinned", "true");
    fireEvent.click(screen.getByRole("button", { name: "menu" }));
    await waitFor(() => expect(overlay).toHaveAttribute("data-pinned", "false"));
  });

  it("选中行的浮层一直显示", () => {
    const { overlay } = renderOverlay(true);
    expect(overlay).toHaveAttribute("data-pinned", "true");
    expect(overlay.className).not.toContain("group-hover:opacity-100");
  });
});
