// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SIDEBAR_DRAG_KIND,
  WORKSPACE_SORT_HANDLE_ATTR,
  WORKSPACE_SORT_ITEM_ATTR,
  WORKSPACE_SORT_LINE_TEST_ID,
  WORKSPACE_SORT_SOURCE_ATTR,
} from "./constants";
import { activeSidebarDrag, claimSidebarDrag } from "./sidebarDragSession";
import type { SortItem } from "./sortDropModel";
import { startWorkspaceSortDrag } from "./workspaceSortDrag";

const ROW_HEIGHT = 20;
const ITEMS: SortItem[] = [
  { uuid: "p1", pinned: true },
  { uuid: "a", pinned: false },
  { uuid: "b", pinned: false },
  { uuid: "c", pinned: false },
];

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 200,
    width: 200,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  };
}

/** 每个项目一块抽屉，抽屉即标题行高度；第 i 个标题中线在 y = i*20 + 10。 */
function buildList(): HTMLElement {
  const list = document.createElement("div");
  list.getBoundingClientRect = () => rect(0, ROW_HEIGHT * ITEMS.length);
  ITEMS.forEach((item, index) => {
    const block = document.createElement("div");
    block.setAttribute(WORKSPACE_SORT_ITEM_ATTR, item.uuid);
    block.getBoundingClientRect = () => rect(index * ROW_HEIGHT, ROW_HEIGHT);
    const handle = document.createElement("div");
    handle.setAttribute(WORKSPACE_SORT_HANDLE_ATTR, item.uuid);
    handle.getBoundingClientRect = () => rect(index * ROW_HEIGHT, ROW_HEIGHT);
    block.appendChild(handle);
    list.appendChild(block);
  });
  document.body.appendChild(list);
  return list;
}

function pointer(type: string, x: number, y: number) {
  window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
}

function sortLine(): HTMLElement | null {
  return document.querySelector(`[data-testid="${WORKSPACE_SORT_LINE_TEST_ID}"]`);
}

function start(list: HTMLElement, onDrop = vi.fn(), sourceUuid = "c", startY = 70) {
  startWorkspaceSortDrag(0, startY, {
    sourceUuid,
    label: sourceUuid,
    list,
    getItems: () => ITEMS,
    onDrop,
  });
  return onDrop;
}

describe("startWorkspaceSortDrag", () => {
  let list: HTMLElement;
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = "";
    list = buildList();
  });
  afterEach(() => {
    // 防御：用例失败时别把松手监听漏给下一个用例；并让「吞 click」窗口到期撤掉。
    pointer("pointerup", 0, 0);
    vi.runAllTimers();
    vi.useRealTimers();
  });

  it("越过阈值后画插入线、标记源项目，松手写入新顺序并清理", () => {
    const onDrop = start(list);
    pointer("pointermove", 0, 25);
    expect(sortLine()).not.toBeNull();
    expect(sortLine()?.hidden).toBe(false);
    expect(sortLine()?.style.top).toBe("19px");
    expect(activeSidebarDrag()).toBe(SIDEBAR_DRAG_KIND.workspaceSort);
    expect(
      list
        .querySelector(`[${WORKSPACE_SORT_ITEM_ATTR}="c"]`)
        ?.getAttribute(WORKSPACE_SORT_SOURCE_ATTR),
    ).toBe("true");

    pointer("pointerup", 0, 25);
    expect(onDrop).toHaveBeenCalledWith(["p1", "c", "a", "b"]);
    expect(sortLine()).toBeNull();
    expect(activeSidebarDrag()).toBeNull();
    expect(list.querySelector(`[${WORKSPACE_SORT_SOURCE_ATTR}]`)).toBeNull();
  });

  it("越过段界：普通项目拖到置顶项目之上时夹到普通段首", () => {
    const onDrop = start(list);
    pointer("pointermove", 0, -50);
    pointer("pointerup", 0, -50);
    expect(onDrop).toHaveBeenCalledWith(["p1", "c", "a", "b"]);
  });

  it("未过阈值就松手：当作点击，不写入也不吞 click", () => {
    const onDrop = start(list);
    pointer("pointermove", 1, 71);
    pointer("pointerup", 1, 71);
    expect(onDrop).not.toHaveBeenCalled();
    expect(sortLine()).toBeNull();
    const click = vi.fn();
    window.addEventListener("click", click);
    window.dispatchEvent(new MouseEvent("click"));
    window.removeEventListener("click", click);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("拖拽松手后吞掉紧随的一次 click", () => {
    start(list);
    pointer("pointermove", 0, 25);
    pointer("pointerup", 0, 25);
    const click = vi.fn();
    document.body.addEventListener("click", click);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(click).not.toHaveBeenCalled();
    // 只吞一次：之后的点击照常。
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.body.removeEventListener("click", click);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("吞到 click 后不留到期计时器（不然测试环境拆掉后才触发会抛未处理异常）", () => {
    start(list);
    pointer("pointermove", 0, 25);
    pointer("pointerup", 0, 25);
    expect(vi.getTimerCount()).toBe(1);
    window.dispatchEvent(new MouseEvent("click"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("吞 click 的窗口到期后不再拦截", () => {
    start(list);
    pointer("pointermove", 0, 25);
    pointer("pointerup", 0, 25);
    vi.runAllTimers();
    const click = vi.fn();
    window.addEventListener("click", click);
    window.dispatchEvent(new MouseEvent("click"));
    window.removeEventListener("click", click);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("原位放下不写入", () => {
    const onDrop = start(list);
    pointer("pointermove", 0, 65);
    pointer("pointerup", 0, 65);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("Esc 取消：移除插入线、不写入，后续松手也不写入", () => {
    const onDrop = start(list);
    pointer("pointermove", 0, 25);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(sortLine()).toBeNull();
    expect(activeSidebarDrag()).toBeNull();
    pointer("pointerup", 0, 25);
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("对话拖拽在途时不进入排序", () => {
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    const onDrop = start(list);
    pointer("pointermove", 0, 25);
    expect(sortLine()).toBeNull();
    pointer("pointerup", 0, 25);
    expect(onDrop).not.toHaveBeenCalled();
    release();
  });

  it("排序中途对话拖拽接管：插入线隐藏且松手不写入", () => {
    const onDrop = start(list);
    pointer("pointermove", 0, 25);
    const release = claimSidebarDrag(SIDEBAR_DRAG_KIND.thread);
    pointer("pointermove", 0, 26);
    expect(sortLine()?.hidden).toBe(true);
    pointer("pointerup", 0, 26);
    expect(onDrop).not.toHaveBeenCalled();
    release();
  });
});
