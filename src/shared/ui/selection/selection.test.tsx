import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  batchIdsFor,
  createSelectionStore,
  isSelectionToggleClick,
  runBatch,
  useSelectionClearTriggers,
  type SelectionStore,
} from "./index";

describe("createSelectionStore", () => {
  let store: SelectionStore;
  beforeEach(() => {
    store = createSelectionStore();
  });

  it("同一范围内切换选中 / 取消，按选中先后排列", () => {
    store.getState().toggle("a", "s1");
    store.getState().toggle("b", "s1");
    expect(store.getState()).toMatchObject({ scope: "s1", ids: ["a", "b"] });
    store.getState().toggle("a", "s1");
    expect(store.getState().ids).toEqual(["b"]);
    store.getState().toggle("b", "s1");
    expect(store.getState()).toMatchObject({ scope: null, ids: [] });
  });

  it("换范围切换时以新的一项重新开始", () => {
    store.getState().toggle("a", "s1");
    store.getState().toggle("x", "s2");
    expect(store.getState()).toMatchObject({ scope: "s2", ids: ["x"] });
  });

  it("replace / clear", () => {
    store.getState().replace(["a", "b"], "s1");
    expect(store.getState().ids).toEqual(["a", "b"]);
    store.getState().replace([], "s1");
    expect(store.getState().scope).toBeNull();
    store.getState().replace(["a"], "s1");
    store.getState().clear();
    expect(store.getState()).toMatchObject({ scope: null, ids: [] });
  });

  it("batchIdsFor：只有在多选里时返回整批", () => {
    expect(batchIdsFor({ ids: ["a", "b"] }, "a")).toEqual(["a", "b"]);
    expect(batchIdsFor({ ids: ["a", "b"] }, "c")).toEqual(["c"]);
    expect(batchIdsFor({ ids: ["a"] }, "a")).toEqual(["a"]);
  });

  it("isSelectionToggleClick 认 Ctrl 与 ⌘", () => {
    expect(isSelectionToggleClick({ ctrlKey: true, metaKey: false })).toBe(true);
    expect(isSelectionToggleClick({ ctrlKey: false, metaKey: true })).toBe(true);
    expect(isSelectionToggleClick({ ctrlKey: false, metaKey: false })).toBe(false);
  });
});

describe("runBatch", () => {
  it("顺序执行，失败项单独记下不影响其余", async () => {
    const order: string[] = [];
    const result = await runBatch(["a", "b", "c"], async (id) => {
      order.push(id);
      if (id === "b") throw new Error("boom");
    });
    expect(order).toEqual(["a", "b", "c"]);
    expect(result).toEqual({ done: ["a", "c"], failed: [{ id: "b", error: "boom" }] });
  });
});

function Harness({ store, suspend }: { store: SelectionStore; suspend?: () => boolean }) {
  useSelectionClearTriggers(store, {
    areaSelector: "[data-testid='area']",
    itemSelector: "[data-testid='item']",
    suspendEsc: suspend,
  });
  return (
    <div>
      <div data-testid="area">
        <div data-testid="item">item</div>
        <button type="button">btn</button>
        <div data-testid="blank">blank</div>
      </div>
      <div data-testid="outside">outside</div>
    </div>
  );
}

describe("useSelectionClearTriggers", () => {
  let store: SelectionStore;
  beforeEach(() => {
    store = createSelectionStore();
    store.getState().replace(["a", "b"], "s1");
  });

  it("Esc 清空；suspendEsc 为真时不清", () => {
    const suspend = vi.fn(() => true);
    const { unmount } = render(<Harness store={store} suspend={suspend} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(store.getState().ids).toEqual(["a", "b"]);
    suspend.mockReturnValue(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(store.getState().ids).toEqual([]);
    unmount();
  });

  it("点列表空白处清空；点列表项、按钮、列表外不清", () => {
    render(<Harness store={store} />);
    fireEvent.click(screen.getByTestId("item"));
    fireEvent.click(screen.getByRole("button", { name: "btn" }));
    fireEvent.click(screen.getByTestId("outside"));
    expect(store.getState().ids).toEqual(["a", "b"]);
    fireEvent.click(screen.getByTestId("blank"));
    expect(store.getState().ids).toEqual([]);
  });

  it("卸载时清空选区", () => {
    const { unmount } = render(<Harness store={store} />);
    unmount();
    expect(store.getState().ids).toEqual([]);
  });
});
