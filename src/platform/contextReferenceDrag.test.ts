// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContextReference } from "../entities/chat";
import { DROP_ACTIVE_ATTR, startContextReferenceDrag } from "./contextReferenceDrag";

const chat = vi.hoisted(() => ({
  over: false,
  deliver: vi.fn(),
}));

vi.mock("./localFileDrag", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./localFileDrag")>();
  return {
    ...actual,
    isOverChatDropzone: () => chat.over,
    setChatDropActive: vi.fn(),
    deliverReferencesToChat: chat.deliver,
  };
});

const REF = { kind: "conversation", title: "排查登录", target: "thread-1" } as ContextReference;

function pointer(type: string, x: number, y: number) {
  window.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y }));
}

describe("startContextReferenceDrag 额外落点", () => {
  beforeEach(() => {
    chat.over = false;
    chat.deliver.mockReset();
  });

  it("经过可放落点时高亮，松手调用 drop 并清掉高亮", () => {
    const element = document.createElement("div");
    const drop = vi.fn();
    startContextReferenceDrag([REF], 0, 0, { resolveDropTarget: () => ({ element, drop }) });

    pointer("pointermove", 40, 40);
    expect(element.getAttribute(DROP_ACTIVE_ATTR)).toBe("true");

    pointer("pointerup", 40, 40);
    expect(drop).toHaveBeenCalledTimes(1);
    expect(element.hasAttribute(DROP_ACTIVE_ATTR)).toBe(false);
    expect(chat.deliver).not.toHaveBeenCalled();
  });

  it("聊天输入框优先：落在输入框里只投递引用，不触发侧栏落点", () => {
    const element = document.createElement("div");
    const drop = vi.fn();
    startContextReferenceDrag([REF], 0, 0, { resolveDropTarget: () => ({ element, drop }) });

    chat.over = true;
    pointer("pointermove", 40, 40);
    expect(element.hasAttribute(DROP_ACTIVE_ATTR)).toBe(false);
    pointer("pointerup", 40, 40);
    expect(chat.deliver).toHaveBeenCalledWith([REF]);
    expect(drop).not.toHaveBeenCalled();
  });

  it("没超过拖拽阈值就松手：当作点击，不触发落点", () => {
    const drop = vi.fn();
    startContextReferenceDrag([REF], 0, 0, {
      resolveDropTarget: () => ({ element: document.createElement("div"), drop }),
    });
    pointer("pointerup", 1, 1);
    expect(drop).not.toHaveBeenCalled();
  });
});
