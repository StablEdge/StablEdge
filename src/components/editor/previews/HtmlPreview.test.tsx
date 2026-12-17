/**
 * 安全底线：HTML 预览 iframe 的 sandbox 只能是 `allow-same-origin`。
 * 同源让注释层能读 iframe DOM；不放开脚本，页面就没有反向操作外层的通道。改这里需要单独安全审查。
 */
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(() => Promise.reject(new Error("no host in test"))),
}));

import { HtmlPreview } from "./HtmlPreview";
import {
  HTML_PREVIEW_FORBIDDEN_SANDBOX_TOKENS,
  HTML_PREVIEW_SANDBOX,
} from "../../../features/editor/html-annotations/constants";

const PWN_KEY = "__htmlPreviewPwned";
const HOSTILE = `<!doctype html><html><body><h1 id="t">hi</h1>
<script>try { parent["${PWN_KEY}"] = 1; window.top["${PWN_KEY}"] = 1; } catch (e) {}</script>
<img src="x" onerror="parent['${PWN_KEY}'] = 2">
</body></html>`;

async function renderPreview(content: string) {
  render(<HtmlPreview path="D:/proj/page.html" content={content} />);
  return (await waitFor(() => screen.getByTestId("html-preview"))) as HTMLIFrameElement;
}

describe("HtmlPreview sandbox 底线", () => {
  it("常量本身就是且只是 allow-same-origin", () => {
    expect(HTML_PREVIEW_SANDBOX).toBe("allow-same-origin");
    const tokens = HTML_PREVIEW_SANDBOX.split(/\s+/).filter(Boolean);
    expect(tokens).toEqual(["allow-same-origin"]);
  });

  it("iframe 的 sandbox 属性精确等于 allow-same-origin，不含任何放开脚本/导航/表单/弹窗的令牌", async () => {
    const iframe = await renderPreview("<p>x</p>");
    const attr = iframe.getAttribute("sandbox");
    expect(attr).toBe("allow-same-origin");
    // jsdom 没有实现 `iframe.sandbox`（DOMTokenList），按属性文本逐个令牌断言。
    const tokens = (attr ?? "").toLowerCase().split(/\s+/);
    for (const token of HTML_PREVIEW_FORBIDDEN_SANDBOX_TOKENS) {
      expect(tokens).not.toContain(token);
    }
    expect(tokens).not.toContain("allow-scripts");
  });

  // jsdom 本身不加载 srcdoc；这条锁的是「页面脚本原样进 srcdoc、外层不自己执行它们」，
  // 真正拦住脚本的是上一条断言的 sandbox 取值（WebView2 里的手测步骤见交付报告）。
  it("srcDoc 里的脚本与内联事件不会在外层留下副作用", async () => {
    const iframe = await renderPreview(HOSTILE);
    expect(iframe.getAttribute("srcdoc")).toContain("<script>");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((window as unknown as Record<string, unknown>)[PWN_KEY]).toBeUndefined();
  });

  it("注释层挂在 iframe 旁边，默认不拦截指针（未进入注释模式时没有覆盖层）", async () => {
    await renderPreview("<p>x</p>");
    expect(screen.getByTestId("html-annotation-toggle")).toBeInTheDocument();
    expect(screen.queryByTestId("html-annotation-overlay")).toBeNull();
  });
});
