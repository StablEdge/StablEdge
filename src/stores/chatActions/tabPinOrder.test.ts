// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../chatStore";
import { DEFAULT_CHAT_GROUP_ID, initialChatGroups } from "./chatGroupActions";
import {
  canTogglePin,
  clampPinnedReorder,
  isOwnPinned,
  pinPredicate,
  placeAtPinBoundary,
  registerPinUnitResolver,
} from "./tabPinOrder";

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(() => Promise.resolve(() => undefined)),
  listenUiEvent: vi.fn(() => Promise.resolve(() => undefined)),
}));

const G = DEFAULT_CHAT_GROUP_ID;
const IDS = ["a", "b", "c", "d", "e"];

function seed(openTabIds: string[] = IDS, pinnedTabIds: string[] = []) {
  useChatStore.setState({
    _loaded: true,
    threads: IDS.map((id) => ({ id, title: id, createdAt: 1, updatedAt: 1, cacheEpoch: 1 })),
    openTabIds,
    pinnedTabIds,
    activeThreadId: openTabIds[0] ?? null,
    ...initialChatGroups(),
  });
}

const tabs = () => useChatStore.getState().openTabIds;
const pinned = () => useChatStore.getState().pinnedTabIds;

beforeEach(() => seed());
afterEach(() => registerPinUnitResolver(null));

describe("前置 / 取消前置", () => {
  it("前置移到最前、排在已前置之后；取消前置移到前置区之后第一位", () => {
    const { togglePinTab } = useChatStore.getState();
    togglePinTab(G, "c");
    expect(tabs()).toEqual(["c", "a", "b", "d", "e"]);
    togglePinTab(G, "e");
    expect(tabs()).toEqual(["c", "e", "a", "b", "d"]);
    expect(pinned()).toEqual(["c", "e"]);

    togglePinTab(G, "c");
    expect(tabs()).toEqual(["e", "c", "a", "b", "d"]);
    expect(pinned()).toEqual(["e"]);
  });

  it("关闭标签时清掉它的前置标志", () => {
    seed(["a", "b", "c"], ["a"]);
    useChatStore.getState().closeTabInGroup(G, "a");
    expect(pinned()).toEqual([]);
  });

  it("新打开的标签出现在前置区之后", () => {
    seed(["a", "b"], ["a", "b"]);
    useChatStore.getState().switchThread("c");
    expect(tabs()).toEqual(["a", "b", "c"]);
    useChatStore.getState().createThread(null);
    const opened = tabs();
    expect(opened.slice(0, 2)).toEqual(["a", "b"]);
    expect(opened).toHaveLength(4);
  });
});

describe("拖动钳制", () => {
  beforeEach(() => seed(["a", "b", "c", "d", "e"], ["a", "b"]));

  it("前置标签之间可以互相拖动", () => {
    useChatStore.getState().reorderTab("b", "a", "before");
    expect(tabs()).toEqual(["b", "a", "c", "d", "e"]);
  });

  it("普通标签拖到前置区前面或中间时停在前置区之后", () => {
    useChatStore.getState().reorderTab("d", "a", "before");
    expect(tabs()).toEqual(["a", "b", "d", "c", "e"]);
    useChatStore.getState().reorderTab("e", "a", "after");
    expect(tabs()).toEqual(["a", "b", "e", "d", "c"]);
  });

  it("前置标签往后拖越界时停在前置区最后一位", () => {
    useChatStore.getState().reorderTab("a", "e", "after");
    expect(tabs()).toEqual(["b", "a", "c", "d", "e"]);
  });

  it("普通区内部照常拖动", () => {
    useChatStore.getState().reorderTab("c", "e", "after");
    expect(tabs()).toEqual(["a", "b", "d", "e", "c"]);
  });

  it("纯函数：无效落点原样返回", () => {
    const ids = ["a", "b"];
    expect(clampPinnedReorder(ids, () => false, "a", "a", "before")).toBe(ids);
  });
});

describe("主从标签组", () => {
  beforeEach(() => {
    // m 是主对话，s1 / s2 是它的从对话。
    registerPinUnitResolver((id) => (id === "s1" || id === "s2" ? "m" : null));
  });

  it("主标签前置时组内从标签整组一起前置，并作为一个单位参与边界判断", () => {
    const ids = ["x", "m", "y", "s1", "s2"];
    const isPinned = pinPredicate(["m"], ids);
    expect(placeAtPinBoundary(ids, isPinned, "m")).toEqual(["m", "s1", "s2", "x", "y"]);
    const placed = ["m", "s1", "s2", "x", "y"];
    expect(clampPinnedReorder(placed, isPinned, "x", "m", "before")).toEqual(placed);
    expect(clampPinnedReorder(placed, isPinned, "y", "s1", "after")).toEqual([
      "m",
      "s1",
      "s2",
      "y",
      "x",
    ]);
  });

  it("从标签不能单独前置；主标签不在本栏时可以", () => {
    const ids = ["m", "s1"];
    expect(canTogglePin("s1", ids)).toBe(false);
    expect(canTogglePin("m", ids)).toBe(true);
    expect(canTogglePin("s1", ["s1"])).toBe(true);
    expect(isOwnPinned(["s1"], ids, "s1")).toBe(false);

    seed(["m", "s1", "a"]);
    useChatStore.setState({
      threads: ["m", "s1", "a"].map((id) => ({
        id,
        title: id,
        createdAt: 1,
        updatedAt: 1,
        cacheEpoch: 1,
      })),
    });
    useChatStore.getState().togglePinTab(G, "s1");
    expect(pinned()).toEqual([]);
    useChatStore.getState().togglePinTab(G, "m");
    expect(pinned()).toEqual(["m"]);
    expect(tabs()).toEqual(["m", "s1", "a"]);
  });
});
