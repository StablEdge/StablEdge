import { render, screen, waitFor } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatMarkdownComponents, markdownDomPurifyConfig } from "./markdownConfig";
import { chatMarkdownConfig } from "../../features/chat/markdown-links/chatMarkdownConfig";
import { resetPathKindCacheForTest } from "./pathKind";
import { __resetSiteFaviconCacheForTests } from "./siteFavicon";

const invokeCmd = vi.hoisted(() => vi.fn());
const fetchBrowserFavicon = vi.hoisted(() => vi.fn(async (_url: string) => null as string | null));

vi.mock("katex/dist/katex.min.css", () => ({}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));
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

const EXISTING: Record<string, boolean> = { "D:\\测试\\报告.md": true };

function renderChat(content: string) {
  return render(
    <XMarkdown
      content={content}
      components={chatMarkdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
      config={chatMarkdownConfig}
    />,
  );
}

const webLinks = () => screen.queryAllByTestId("chat-web-link");
const webHrefs = () => webLinks().map((a) => a.getAttribute("href"));

beforeEach(() => {
  resetPathKindCacheForTest();
  __resetSiteFaviconCacheForTests();
  invokeCmd.mockReset();
  invokeCmd.mockImplementation(async (cmd: string, args: { path: string }) => {
    if (cmd !== "fs_stat") return null;
    if (!(args.path in EXISTING)) throw new Error("not found");
    return { size: 1, is_file: EXISTING[args.path] };
  });
});

describe("对话 Markdown 网址链接（真实 XMarkdown 渲染）", () => {
  it("截图回归：## 生产模式 `http://127.0.0.1:8787/` 渲染成网址链接且文字保留端口", () => {
    renderChat("## 生产模式 `http://127.0.0.1:8787/`");
    const [link] = webLinks();
    expect(link).toBeDefined();
    expect(link).toHaveAttribute("href", "http://127.0.0.1:8787/");
    expect(link).toHaveTextContent("8787");
    expect(link.querySelector("code")).not.toBeNull();
  });

  it.each([
    ["段落", "访问 https://example.com/a 查看"],
    ["标题", "## 文档 https://example.com/a"],
    ["列表", "- 第一项 https://example.com/a"],
    ["表格", "| 名称 | 地址 |\n| --- | --- |\n| 文档 | https://example.com/a |"],
    ["引用块", "> 参考 https://example.com/a"],
    ["粗体", "**https://example.com/a**"],
    ["斜体", "*https://example.com/a*"],
  ])("%s里的裸 URL 渲染成 chat-web-link", (_where, content) => {
    renderChat(content);
    expect(webHrefs()).toEqual(["https://example.com/a"]);
  });

  it("行内代码里的 URL 渲染成链接", () => {
    renderChat("打开 `https://example.com/docs?q=1` 即可");
    expect(webHrefs()).toEqual(["https://example.com/docs?q=1"]);
    expect(webLinks()[0]).toHaveTextContent("https://example.com/docs?q=1");
  });

  it("围栏代码块里的 URL 不出现链接", () => {
    const { container } = renderChat("```bash\ncurl http://127.0.0.1:8787/\n```");
    expect(webLinks()).toHaveLength(0);
    expect(container.textContent).toContain("http://127.0.0.1:8787/");
  });

  it("全角括号、中文句号紧跟时 href 不带后面的字", () => {
    renderChat("见（http://x.com/a）与 http://x.com/a。后文");
    expect(webHrefs()).toEqual(["http://x.com/a", "http://x.com/a"]);
  });

  it("网址后直接跟中文不吞进 href", () => {
    const { container } = renderChat("打开http://x.com/a获取详情");
    expect(webHrefs()).toEqual(["http://x.com/a"]);
    expect(container.textContent).toContain("获取详情");
  });

  it("普通行内代码不出现链接", () => {
    renderChat("运行 `npm run dev`，再调用 `foo.bar()`");
    expect(webLinks()).toHaveLength(0);
    expect(screen.queryByTestId("chat-path-link")).toBeNull();
  });
});

describe("对话 Markdown 正文裸路径（真实 XMarkdown 渲染）", () => {
  it("存在的裸盘符路径经 stat 后渲染成路径链接", async () => {
    renderChat("报告已写到 D:\\测试\\报告.md 了");
    const link = await screen.findByTestId("chat-path-link");
    expect(link).toHaveTextContent("D:\\测试\\报告.md");
    expect(invokeCmd).toHaveBeenCalledWith("fs_stat", { path: "D:\\测试\\报告.md" });
  });

  it("不存在的裸路径退回纯文本，不留一个点不开的链接", async () => {
    const { container } = renderChat("见 D:\\不存在\\a.md 说明");
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith("fs_stat", expect.anything()));
    expect(screen.queryByTestId("chat-path-link")).toBeNull();
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("D:\\不存在\\a.md");
  });

  it("「D:\\测试\\报告.md 和 c.txt」只把前一个路径当链接", async () => {
    const { container } = renderChat("D:\\测试\\报告.md 和 c.txt");
    expect(await screen.findByTestId("chat-path-link")).toHaveTextContent("D:\\测试\\报告.md");
    expect(container.textContent).toContain("和 c.txt");
  });

  it("裸 UNC 文本不变成链接，也不触发 stat", async () => {
    const { container } = renderChat("共享盘 \\\\\\\\srv\\share\\x.md 上");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container.querySelector("a")).toBeNull();
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
