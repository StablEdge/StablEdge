import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  listener: undefined as ((focused: boolean) => void) | undefined,
  unsubscribe: vi.fn(),
  subscribe: vi.fn(),
}));

vi.mock("../../platform/windowFocus", () => ({
  subscribeWindowFocus: mocks.subscribe,
}));

import { AssistantOrbVisual } from "./AssistantOrbButton";

function visual(container: HTMLElement): HTMLElement {
  const el = container.querySelector<HTMLElement>(".sd-siri-orb__visual");
  if (!el) throw new Error("orb visual not rendered");
  return el;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listener = undefined;
  mocks.subscribe.mockImplementation((listener: (focused: boolean) => void) => {
    mocks.listener = listener;
    return Promise.resolve(mocks.unsubscribe);
  });
});

describe("AssistantOrbVisual", () => {
  it("主窗口失焦时暂停循环动画，重新聚焦后恢复", async () => {
    const { container } = render(<AssistantOrbVisual pauseWhenBlurred />);
    expect(visual(container).dataset.orbPaused).toBeUndefined();

    await act(async () => {
      mocks.listener?.(false);
    });
    expect(visual(container).dataset.orbPaused).toBe("true");

    await act(async () => {
      mocks.listener?.(true);
    });
    expect(visual(container).dataset.orbPaused).toBeUndefined();
  });

  it("卸载时取消焦点订阅", async () => {
    const { unmount } = render(<AssistantOrbVisual pauseWhenBlurred />);
    await act(async () => {});
    unmount();
    expect(mocks.unsubscribe).toHaveBeenCalledOnce();
  });

  it("去掉了外圈光晕，其余六层还在", () => {
    const { container } = render(<AssistantOrbVisual />);
    expect(container.querySelector(".sd-siri-orb__halo")).toBeNull();
    for (const part of ["void", "mesh", "rim-a", "rim-b", "glint", "shine"]) {
      expect(container.querySelector(`.sd-siri-orb__${part}`)).not.toBeNull();
    }
  });

  it("未开启时（岛窗口）不订阅焦点", () => {
    const { container } = render(<AssistantOrbVisual />);
    expect(mocks.subscribe).not.toHaveBeenCalled();
    expect(visual(container).dataset.orbPaused).toBeUndefined();
  });
});
