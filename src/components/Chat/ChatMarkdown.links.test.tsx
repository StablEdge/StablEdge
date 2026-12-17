import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSiteFaviconCacheForTests } from "./siteFavicon";

const fetchBrowserFavicon = vi.hoisted(() => vi.fn(async (_url: string) => null as string | null));

vi.mock("katex/dist/katex.min.css", () => ({}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../stores/browserTabManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/browserTabManager")>()),
  fetchBrowserFavicon,
}));
vi.mock("../../features/chat-peek/openFromChat", () => ({
  openChatUrl: vi.fn(() => Promise.resolve()),
  openChatUrlInEditor: vi.fn(),
  openChatFile: vi.fn(() => Promise.resolve()),
  wantsDirectOpen: () => false,
}));
// 不 mock XMarkdown；只让放字立即完成，流式与否由 `streaming` 决定。
vi.mock("./useStreamingReveal", () => ({
  useStreamingReveal: (content: string, streaming: boolean) => ({
    text: content,
    revealing: streaming,
  }),
}));

const { ChatMarkdown } = await import("./ChatMarkdown");

const webHrefs = () => screen.queryAllByTestId("chat-web-link").map((a) => a.getAttribute("href"));

beforeEach(() => {
  vi.clearAllMocks();
  __resetSiteFaviconCacheForTests();
});

describe("ChatMarkdown 流式渲染中的网址", () => {
  it("在写块里裸 URL 写完整后出现链接", async () => {
    const { rerender } = render(<ChatMarkdown content="文档在 https://exa" streaming />);
    rerender(<ChatMarkdown content="文档在 https://example.com/a 里" streaming />);
    await waitFor(() => expect(webHrefs()).toEqual(["https://example.com/a"]));
  });

  it("在写块里的半截 origin 不触发抓取站点图标", async () => {
    const { rerender } = render(<ChatMarkdown content="见 http://exa" streaming />);
    rerender(<ChatMarkdown content="见 http://examp" streaming />);
    rerender(<ChatMarkdown content="见 http://example.com/ 首页" streaming />);
    await waitFor(() => expect(webHrefs()).toEqual(["http://example.com/"]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchBrowserFavicon).not.toHaveBeenCalled();
  });

  it("定稿块与流结束后的整段渲染照常抓取图标", async () => {
    const content = "见 http://example.com/ 首页\n\n下一段";
    const { rerender } = render(<ChatMarkdown content={content} streaming />);
    await waitFor(() => expect(fetchBrowserFavicon).toHaveBeenCalledWith("http://example.com/"));
    fetchBrowserFavicon.mockClear();
    __resetSiteFaviconCacheForTests();
    rerender(<ChatMarkdown content={content} />);
    await waitFor(() => expect(fetchBrowserFavicon).toHaveBeenCalledWith("http://example.com/"));
    expect(fetchBrowserFavicon).not.toHaveBeenCalledWith("http://exa/");
  });

  it("流结束后行内代码 URL 保留端口显示", async () => {
    render(<ChatMarkdown content={"## 生产模式 `http://127.0.0.1:8787/`"} />);
    const link = await screen.findByTestId("chat-web-link");
    expect(link).toHaveTextContent("http://127.0.0.1:8787/");
  });
});
