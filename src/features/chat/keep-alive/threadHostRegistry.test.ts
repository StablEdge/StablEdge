// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";
import { THREAD_HOST_ATTR, ThreadHostRegistry } from "./threadHostRegistry";
import { planThreadMounts, type ThreadMountCache } from "./threadMountPlan";

const SAVED_TOP = 420;

function scrollable(el: HTMLElement) {
  let top = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  return el;
}

/** 模拟浏览器：节点被摘下再插入时滚动位置归零。 */
function resetScrollOnInsert() {
  const original = Node.prototype.insertBefore;
  return vi.spyOn(Node.prototype, "insertBefore").mockImplementation(function <T extends Node>(
    this: Node,
    node: T,
    child: Node | null,
  ): T {
    if (node instanceof HTMLElement) {
      node.querySelectorAll<HTMLElement>(`[${CHAT_SCROLL_ROOT_ATTR}]`).forEach((el) => {
        el.scrollTop = 0;
      });
    }
    return original.call(this, node, child) as T;
  });
}

function hostWithScroller(registry: ThreadHostRegistry, key: string) {
  const host = registry.hostFor(key);
  const scroller = scrollable(document.createElement("div"));
  scroller.setAttribute(CHAT_SCROLL_ROOT_ATTR, "");
  host.appendChild(scroller);
  return { host, scroller };
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("ThreadHostRegistry", () => {
  it("同一 key 复用同一个 display:contents 宿主节点", () => {
    const registry = new ThreadHostRegistry();
    const host = registry.hostFor("a");
    expect(registry.hostFor("a")).toBe(host);
    expect(host.style.display).toBe("contents");
    expect(host.getAttribute(THREAD_HOST_ATTR)).toBe("a");
  });

  it("按 keys 顺序摆进槽位，槽位里别的子节点不动", () => {
    const registry = new ThreadHostRegistry();
    const slot = document.body.appendChild(document.createElement("div"));
    const foreign = slot.appendChild(document.createElement("span"));
    registry.place(slot, ["b", "a"]);
    expect([...slot.children].map((el) => el.getAttribute(THREAD_HOST_ATTR))).toEqual([
      "b",
      "a",
      null,
    ]);
    registry.place(slot, ["a", "b"]);
    expect([...slot.children].map((el) => el.getAttribute(THREAD_HOST_ATTR))).toEqual([
      "a",
      "b",
      null,
    ]);
    expect(foreign.isConnected).toBe(true);
  });

  it("换槽位（无 moveBefore）时还原滚动位置", () => {
    const registry = new ThreadHostRegistry();
    const left = document.body.appendChild(document.createElement("div"));
    const right = document.body.appendChild(document.createElement("div"));
    const { host, scroller } = hostWithScroller(registry, "a");
    registry.place(left, ["a"]);
    scroller.scrollTop = SAVED_TOP;
    const insert = resetScrollOnInsert();
    registry.place(right, ["a"]);
    expect(insert).toHaveBeenCalled();
    expect(host.parentElement).toBe(right);
    expect(scroller.scrollTop).toBe(SAVED_TOP);
  });

  it("停车再摆回时按停车那一刻的快照还原", () => {
    const registry = new ThreadHostRegistry();
    const parking = document.body.appendChild(document.createElement("div"));
    const slot = document.body.appendChild(document.createElement("div"));
    registry.setParking(parking);
    const { host, scroller } = hostWithScroller(registry, "a");
    registry.place(slot, ["a"]);
    scroller.scrollTop = SAVED_TOP;
    resetScrollOnInsert();
    registry.park(host);
    expect(host.parentElement).toBe(parking);
    expect(scroller.scrollTop).toBe(0);
    registry.place(slot, ["a"]);
    expect(scroller.scrollTop).toBe(SAVED_TOP);
  });

  it("支持 moveBefore 时用它原子移动", () => {
    const registry = new ThreadHostRegistry();
    const slot = document.body.appendChild(document.createElement("div"));
    const other = document.body.appendChild(document.createElement("div"));
    registry.place(other, ["a"]);
    const moveBefore = vi.fn(function (this: Node, node: Node, child: Node | null) {
      Node.prototype.insertBefore.call(this, node, child);
    });
    Object.assign(slot, { moveBefore });
    registry.place(slot, ["a"]);
    expect(moveBefore).toHaveBeenCalledWith(registry.hostFor("a"), null);
  });

  it("focus 在宿主内时移动后还给原元素", () => {
    const registry = new ThreadHostRegistry();
    const left = document.body.appendChild(document.createElement("div"));
    const right = document.body.appendChild(document.createElement("div"));
    const input = registry.hostFor("a").appendChild(document.createElement("textarea"));
    registry.place(left, ["a"]);
    input.focus();
    registry.place(right, ["a"]);
    expect(document.activeElement).toBe(input);
  });

  it("retain 丢掉不再挂载的宿主", () => {
    const registry = new ThreadHostRegistry();
    const slot = document.body.appendChild(document.createElement("div"));
    const stale = registry.hostFor("old");
    registry.place(slot, ["old", "a"]);
    registry.retain(new Set(["a"]));
    expect(stale.isConnected).toBe(false);
    expect(registry.hostFor("old")).not.toBe(stale);
  });
});

describe("planThreadMounts", () => {
  const never = () => false;

  it("对话换栏后宿主 key 不变（就是 threadId），空栏给草稿 key", () => {
    const cache: ThreadMountCache = new Map();
    const before = planThreadMounts(
      [
        { groupId: "L", tabIds: ["a", "b"], activeId: "a" },
        { groupId: "R", tabIds: [], activeId: null },
      ],
      "L",
      cache,
      never,
    );
    expect(before.slotKeys).toEqual({ L: ["a"], R: ["draft:R"] });
    const after = planThreadMounts(
      [
        { groupId: "L", tabIds: ["b"], activeId: "b" },
        { groupId: "R", tabIds: ["a"], activeId: "a" },
      ],
      "R",
      cache,
      never,
    );
    expect(after.slotKeys).toEqual({ L: ["b"], R: ["a"] });
    expect(after.mounts.find((m) => m.key === "a")).toMatchObject({ groupId: "R", focused: true });
  });

  it("同一对话开在两栏：活动那栏认领 threadId，另一栏带栏前缀", () => {
    const plan = planThreadMounts(
      [
        { groupId: "L", tabIds: ["x", "a"], activeId: "x" },
        { groupId: "R", tabIds: ["a"], activeId: "a" },
      ],
      "L",
      new Map(),
      (id) => id === "a",
    );
    expect(plan.slotKeys).toEqual({ L: ["x", "dup:L:a"], R: ["a"] });
  });

  it("该栏活动对话与标签数组都没变时沿用上次结果（流式刚结束不卸载）", () => {
    const cache: ThreadMountCache = new Map();
    const tabIds = ["a", "b"];
    let pinned = true;
    const first = planThreadMounts(
      [{ groupId: "L", tabIds, activeId: "a" }],
      "L",
      cache,
      () => pinned,
    );
    pinned = false;
    const second = planThreadMounts(
      [{ groupId: "L", tabIds, activeId: "a" }],
      "L",
      cache,
      () => pinned,
    );
    expect(first.slotKeys.L).toEqual(["a", "b"]);
    expect(second.slotKeys.L).toEqual(["a", "b"]);
  });
});
