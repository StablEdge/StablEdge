import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { Thread } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { SidebarThreadList } from "./SidebarThreadList";

vi.mock("../../../platform/invoke", async () => {
  const actual = await vi.importActual<typeof import("../../../platform/invoke")>(
    "../../../platform/invoke",
  );
  return {
    ...actual,
    invokeCmd: vi.fn(() => Promise.resolve([])),
    invokeCommand: vi.fn(() => Promise.resolve([])),
  };
});

const THREADS: Thread[] = Array.from({ length: 20 }, (_, index) => ({
  id: `t${index}`,
  title: `对话${index}`,
  createdAt: 0,
  updatedAt: 100 - index,
  workspaceUuid: "ws-a",
}));

const OTHER: Thread[] = [{ id: "o1", title: "子抽屉", createdAt: 0, updatedAt: 1 }];

function list(threads: Thread[], active: string, testId: string) {
  return (
    <div data-testid={testId}>
      <SidebarThreadList
        threads={threads}
        rowProps={{
          activeThreadId: active,
          onSwitch: vi.fn(),
          onDelete: vi.fn(),
          onRename: vi.fn(),
          onTogglePin: vi.fn(),
        }}
        emptyText="空"
      />
    </div>
  );
}

function ui(active: string, withOther = false) {
  return (
    <div>
      <button type="button" data-testid="outside">
        外面
      </button>
      {list(THREADS, active, "main-list")}
      {withOther && list(OTHER, active, "other-list")}
    </div>
  );
}

function itemIds(scope: HTMLElement = document.body): string[] {
  return within(scope)
    .queryAllByTestId("sidebar-thread-item")
    .map((el) => el.dataset.threadId ?? "");
}

function keptIds(): string[] {
  const box = screen.queryByTestId("sidebar-thread-kept");
  return box ? itemIds(box) : [];
}

function pressRow(id: string) {
  const row = screen.getAllByTestId("sidebar-thread-item").find((el) => el.dataset.threadId === id);
  if (!row) throw new Error(`没有对话行 ${id}`);
  fireEvent.pointerDown(row);
}

function loadMore() {
  const button = screen.getByTestId("sidebar-load-more");
  fireEvent.pointerDown(button);
  fireEvent.click(button);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({ threads: THREADS });
});

describe("左栏连续点选期间不收起，离开后再收", () => {
  it("加载更多后在列表里点开别的对话，条数不变；按到列表外才收回最近 6 条", () => {
    const view = render(ui("t0"));
    expect(itemIds()).toHaveLength(6);
    loadMore();
    expect(itemIds()).toHaveLength(16);

    pressRow("t9");
    view.rerender(ui("t9"));
    expect(itemIds()).toHaveLength(16);
    expect(keptIds()).toEqual([]);

    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(itemIds()).toHaveLength(7);
    expect(keptIds()).toEqual(["t9"]);
  });

  it("底部临时保留的那条在点选期间不消失，离开列表后才收起", () => {
    const view = render(ui("t9"));
    expect(keptIds()).toEqual(["t9"]);

    pressRow("t2");
    view.rerender(ui("t2"));
    expect(keptIds()).toEqual(["t9"]);

    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(keptIds()).toEqual([]);
    expect(itemIds()).toHaveLength(6);
  });

  it("在另一列（子抽屉）里点选也算还在左栏，这一列保留的那条不收", () => {
    const view = render(ui("t9", true));
    expect(keptIds()).toEqual(["t9"]);
    pressRow("o1");
    view.rerender(ui("o1", true));
    expect(itemIds(screen.getByTestId("main-list"))).toContain("t9");

    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(itemIds(screen.getByTestId("main-list"))).not.toContain("t9");
  });

  it("窗口失焦也算离开", () => {
    const view = render(ui("t9"));
    pressRow("t2");
    view.rerender(ui("t2"));
    fireEvent.blur(window);
    expect(keptIds()).toEqual([]);
  });

  it("没在列表里点选时（从别处切换对话）照旧立刻收回", () => {
    const view = render(ui("t0"));
    loadMore();
    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(itemIds()).toHaveLength(16);

    view.rerender(ui("t9"));
    expect(itemIds()).toHaveLength(7);
    expect(keptIds()).toEqual(["t9"]);
  });
});
