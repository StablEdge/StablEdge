import { beforeEach, describe, expect, it, vi } from "vitest";
import { starterCard } from "../pluginCardTestFixtures";
import {
  bindStarterViewInstance,
  claimStarterViewApply,
  closeStarterView,
  closeStarterViewIfCurrent,
  isStarterViewOpenFor,
  resetStarterViewStore,
  toggleStarterView,
  unbindStarterViewInstance,
  useStarterViewStore,
  type StarterViewOpenRequest,
} from "./starterViewStore";

function fakeElement(): HTMLElement {
  return { isConnected: true, focus: vi.fn() } as unknown as HTMLElement;
}

function openRequest(slotId: string): StarterViewOpenRequest {
  return { slotId, card: starterCard(), anchor: fakeElement(), trigger: fakeElement() };
}

const BINDING = { pluginId: "com.example.demo", cardId: "outline", source: "static" } as const;

beforeEach(() => {
  resetStarterViewStore();
});

describe("单例浮层", () => {
  it("开另一张卡直接替换当前的，seq 递增", () => {
    toggleStarterView(openRequest("a"));
    const first = useStarterViewStore.getState().active;
    toggleStarterView(openRequest("b"));
    const second = useStarterViewStore.getState().active;

    expect(isStarterViewOpenFor("a")).toBe(false);
    expect(isStarterViewOpenFor("b")).toBe(true);
    expect(second?.seq).toBeGreaterThan(first?.seq ?? Infinity);
  });

  it("同一张卡再点一下是关，焦点回查看按钮", () => {
    const request = openRequest("a");
    toggleStarterView(request);
    toggleStarterView(openRequest("a"));

    expect(useStarterViewStore.getState().active).toBeNull();
    expect(request.trigger.focus).toHaveBeenCalledTimes(1);
  });

  it("点外面关不抢焦点；迟到的关闭不误关新开的", () => {
    const request = openRequest("a");
    toggleStarterView(request);
    closeStarterView();
    expect(request.trigger.focus).not.toHaveBeenCalled();

    toggleStarterView(openRequest("a"));
    const stale = useStarterViewStore.getState().active?.seq ?? 0;
    toggleStarterView(openRequest("b"));
    closeStarterViewIfCurrent(stale);
    expect(isStarterViewOpenFor("b")).toBe(true);
  });
});

describe("会话绑定", () => {
  it("apply 只认一次：第一次拿到绑定的卡，第二次拿不到", () => {
    bindStarterViewInstance("inst-1", BINDING);
    expect(claimStarterViewApply("inst-1")).toEqual(BINDING);
    expect(claimStarterViewApply("inst-1")).toBeNull();
  });

  it("没绑定或已解绑的会话一律拿不到", () => {
    expect(claimStarterViewApply("unknown")).toBeNull();
    bindStarterViewInstance("inst-2", BINDING);
    unbindStarterViewInstance("inst-2");
    expect(claimStarterViewApply("inst-2")).toBeNull();
  });
});
