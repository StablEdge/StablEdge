// @vitest-environment jsdom
/**
 * 契约：消息列表的渲染异常必须停在对话区，不能冒到窗口级边界。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ChatMessageListBoundary } from "./ChatMessageListBoundary";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.restoreAllMocks();
});

function Boom(): never {
  throw new Error("teardown blew up");
}

function mount(children: React.ReactNode) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<ChatMessageListBoundary>{children}</ChatMessageListBoundary>));
}

describe("ChatMessageListBoundary", () => {
  it("接住子树异常并给出重试入口，不再向上抛", () => {
    // React 会把捕获到的异常同时打到 console.error，这里静音以免污染测试输出。
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => mount(<Boom />)).not.toThrow();
    expect(host!.textContent).toContain("消息列表渲染出错");
    expect(host!.querySelector("button")).toBeTruthy();
  });

  it("点击重试后恢复渲染正常内容", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mount(<Boom />);

    act(() => root!.render(<ChatMessageListBoundary>正常内容</ChatMessageListBoundary>));
    act(() => host!.querySelector("button")!.click());

    expect(host!.textContent).toBe("正常内容");
  });
});
