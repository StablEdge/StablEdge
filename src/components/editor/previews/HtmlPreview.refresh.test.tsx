/**
 * 内嵌 HTML 预览的刷新（根因 G / E / B2）：
 * - 内联过的 CSS 变了 → 重新内联，只换同一个 iframe 的 srcDoc；
 * - 同一文件内刷新，新文档 load 后恢复滚动位置；
 * - 正文含脚本时出现脚本预览条，脚本预览起不来时退回静态并给「重试」；
 * - 评论框打开时内容变化不替换 srcDoc，关闭后才替换。
 *
 * jsdom 不加载 srcdoc：load 用 fireEvent.load 手动触发，iframe 的文档内容由测试自己填。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({
  css: "p{color:red}",
  cssModified: 1,
  openInBrowser: vi.fn(),
}));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: vi.fn(async (cmd: string) => {
    if (cmd === CMD.FS_STAT) return { size: 10, is_file: true, modified_ms: mocks.cssModified };
    if (cmd === CMD.FS_READ_TEXT) return mocks.css;
    if (cmd === CMD.FS_READ_AS_DATA_URL) return "data:image/png;base64,AA";
    if (cmd === CMD.HTML_PREVIEW_SESSION_OPEN) throw new Error("no preview host in test");
    return undefined;
  }),
}));
vi.mock("../htmlOpen", () => ({ previewHtmlInBrowserTab: mocks.openInBrowser }));

import { HtmlPreview } from "./HtmlPreview";
import {
  refreshInlinePreviews,
  resetInlinePreviewRegistryForTest,
} from "../../../features/editor/disk-sync/inlinePreviewRegistry";
import { useHtmlAnnotationStore } from "../../../features/editor/html-annotations/htmlAnnotationStore";

const PAGE = "D:\\proj\\page.html";
const WITH_CSS =
  '<html><head><link rel="stylesheet" href="s.css"></head><body><p>x</p></body></html>';
/** 防抖 300ms，等待留足余量。 */
const SETTLE = { timeout: 2000 };

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

async function frame(): Promise<HTMLIFrameElement> {
  return (await waitFor(() => screen.getByTestId("html-preview"))) as HTMLIFrameElement;
}

const srcdoc = (iframe: HTMLIFrameElement) => iframe.getAttribute("srcdoc") ?? "";

beforeEach(() => {
  mocks.css = "p{color:red}";
  mocks.cssModified = 1;
  mocks.openInBrowser.mockClear();
  resetInlinePreviewRegistryForTest();
  useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
});

describe("HtmlPreview 刷新", () => {
  it("依赖的 CSS 变了：重新内联，仍是同一个 iframe 元素", async () => {
    render(<HtmlPreview path={PAGE} content={WITH_CSS} />);
    const iframe = await frame();
    await waitFor(() => expect(srcdoc(iframe)).toContain("color:red"));

    mocks.css = "p{color:blue}";
    mocks.cssModified = 2;
    await act(async () => {
      expect(await refreshInlinePreviews(["D:\\proj\\s.css"])).toBe(1);
    });
    await waitFor(() => expect(srcdoc(iframe)).toContain("color:blue"), SETTLE);
    expect(screen.getByTestId("html-preview")).toBe(iframe);
  });

  it("不相关的文件变化不触发重新内联", async () => {
    render(<HtmlPreview path={PAGE} content={WITH_CSS} />);
    await waitFor(async () => expect(srcdoc(await frame())).toContain("color:red"));
    expect(await refreshInlinePreviews(["D:\\proj\\other.css"])).toBe(0);
  });

  it("同一文件内刷新：新文档 load 后恢复滚动位置", async () => {
    const { rerender } = render(<HtmlPreview path={PAGE} content="<p>v1</p>" />);
    const iframe = await frame();
    await waitFor(() => expect(srcdoc(iframe)).toContain("v1"));
    const win = iframe.contentWindow!;
    Object.defineProperty(win, "scrollX", { value: 0, configurable: true });
    Object.defineProperty(win, "scrollY", { value: 240, configurable: true });
    const scrollTo = vi.fn();
    win.scrollTo = scrollTo as unknown as Window["scrollTo"];

    rerender(<HtmlPreview path={PAGE} content="<p>v2</p>" />);
    await waitFor(() => expect(srcdoc(iframe)).toContain("v2"), SETTLE);
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.load(iframe);
    expect(scrollTo).toHaveBeenCalledWith(0, 240);
    expect(screen.getByTestId("html-preview")).toBe(iframe);
  });

  it("正文含脚本时显示预览条；脚本预览起不来时退回静态并给重试；无脚本不显示", async () => {
    const { rerender } = render(<HtmlPreview path={PAGE} content="<p>x</p>" />);
    await frame();
    expect(screen.queryByTestId("html-preview-bar")).toBeNull();
    rerender(<HtmlPreview path={PAGE} content="<p>x</p><script>1</script>" />);
    const bar = screen.getByTestId("html-preview-bar");
    await waitFor(() => expect(bar).toHaveAttribute("data-state", "failed"));
    expect(screen.getByTestId("html-preview-retry")).toBeInTheDocument();
    expect(screen.queryByTestId("html-preview-script")).toBeNull();
    // 旧的「预览不执行脚本」提示条不再出现，也不再自动开浏览器标签。
    expect(screen.queryByTestId("html-preview-script-notice")).toBeNull();
    expect(mocks.openInBrowser).not.toHaveBeenCalled();
  });

  it("评论框打开时内容变化不替换 srcDoc，关闭评论框后才替换", async () => {
    const { rerender } = render(<HtmlPreview path={PAGE} content="<p>v1</p>" />);
    const iframe = await frame();
    await waitFor(() => expect(srcdoc(iframe)).toContain("v1"));
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<h1 id="title">Hello</h1>';
    const h1 = doc.getElementById("title")!;
    h1.getBoundingClientRect = () => rect(10, 20, 200, 40);
    iframe.getBoundingClientRect = () => rect(0, 0, 800, 600);
    doc.elementFromPoint = () => h1;

    fireEvent.click(screen.getByTestId("html-annotation-toggle"));
    fireEvent.click(screen.getByTestId("html-annotation-overlay"), { clientX: 50, clientY: 30 });
    expect(screen.getByTestId("html-annotation-comment")).toBeInTheDocument();

    rerender(<HtmlPreview path={PAGE} content="<p>v2</p>" />);
    await waitFor(() => screen.getByTestId("html-preview-refresh-held"), SETTLE);
    expect(srcdoc(iframe)).toContain("v1");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(srcdoc(iframe)).toContain("v2"));
    expect(screen.queryByTestId("html-preview-refresh-held")).toBeNull();
    expect(screen.getByTestId("html-preview")).toBe(iframe);
  });
});
