/**
 * `MarkdownErrorBoundary` 复位回归。
 *
 * 无 `resetKey` 时 `hasError` 一置真就永久锁死：流式中一帧半截 markdown 打翻它，
 * 这条消息在本次会话里就再也回不到富文本，只能重启应用。
 */
import { render, screen, waitFor } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { describe, expect, it, vi } from "vitest";
import {
  MarkdownErrorBoundary,
  chatMarkdownComponents,
  markdownComponents,
  markdownDomPurifyConfig,
} from "./markdownConfig";

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../utils/localFileUrl", () => ({
  getLocalFileUrl: vi.fn(async (path: string) => `data:image/png;base64,${btoa(path)}`),
}));
vi.mock("./imageLightboxStore", () => ({
  openImageLightbox: vi.fn(),
}));

function Boom({ explode }: { explode: boolean }) {
  if (explode) throw new Error("markdown blew up");
  return <div>富文本</div>;
}

describe("MarkdownErrorBoundary", () => {
  it("抛错时退化为纯文本兜底", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <MarkdownErrorBoundary resetKey="a" fallback={<div>纯文本</div>}>
        <Boom explode />
      </MarkdownErrorBoundary>,
    );
    expect(screen.getByText("纯文本")).toBeInTheDocument();
    spy.mockRestore();
  });

  it("resetKey 变化后复位重渲，不再锁死在纯文本", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(
      <MarkdownErrorBoundary resetKey="streaming" fallback={<div>纯文本</div>}>
        <Boom explode />
      </MarkdownErrorBoundary>,
    );
    expect(screen.getByText("纯文本")).toBeInTheDocument();

    // 流结束：调用方把 resetKey 从常量换成最终内容。
    rerender(
      <MarkdownErrorBoundary resetKey="最终内容" fallback={<div>纯文本</div>}>
        <Boom explode={false} />
      </MarkdownErrorBoundary>,
    );
    expect(screen.getByText("富文本")).toBeInTheDocument();
    spy.mockRestore();
  });

  it("resetKey 不变时保持兜底，不逐帧重试", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(
      <MarkdownErrorBoundary resetKey="streaming" fallback={<div>纯文本</div>}>
        <Boom explode />
      </MarkdownErrorBoundary>,
    );
    rerender(
      <MarkdownErrorBoundary resetKey="streaming" fallback={<div>纯文本</div>}>
        <Boom explode={false} />
      </MarkdownErrorBoundary>,
    );
    expect(screen.getByText("纯文本")).toBeInTheDocument();
    spy.mockRestore();
  });
});

describe("对话 Markdown 图片", () => {
  it("渲染 Markdown 图片语法中的受信资源图片", () => {
    const { container } = render(
      <XMarkdown
        content="![架构图](https://asset.localhost/architecture.png)"
        components={markdownComponents}
        dompurifyConfig={markdownDomPurifyConfig}
      />,
    );
    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", "https://asset.localhost/architecture.png");
    expect(image).toHaveAttribute("alt", "架构图");
  });

  it("渲染原始 img 标签中的 data 图片", () => {
    const { container } = render(
      <XMarkdown
        content={'<img src="data:image/png;base64,AA==" alt="结果图">'}
        components={markdownComponents}
        dompurifyConfig={markdownDomPurifyConfig}
      />,
    );
    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", "data:image/png;base64,AA==");
    expect(image).toHaveAttribute("alt", "结果图");
  });

  it("把工作区相对图片路径转成可加载的 data URL", async () => {
    const { container } = render(
      <XMarkdown
        content="![本地结果](outputs/result.png)"
        components={markdownComponents}
        dompurifyConfig={markdownDomPurifyConfig}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")?.getAttribute("src")).toMatch(
        /^data:image\/png;base64,/,
      );
    });
  });

  it("把原始 img 中的 file URL 转成可加载的 data URL", async () => {
    const { container } = render(
      <XMarkdown
        content={'<img src="file:///D:/workspace/result.png" alt="本地结果">'}
        components={markdownComponents}
        dompurifyConfig={markdownDomPurifyConfig}
      />,
    );
    await waitFor(() => {
      expect(container.querySelector("img")?.getAttribute("src")).toMatch(
        /^data:image\/png;base64,/,
      );
    });
  });

  it("拒绝未知或可执行协议", () => {
    const { container } = render(
      <XMarkdown
        content={'<img src="javascript:alert(1)" alt="危险图片">'}
        components={markdownComponents}
        dompurifyConfig={markdownDomPurifyConfig}
      />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("危险图片")).toBeInTheDocument();
  });
});

describe("对话 Markdown 标题", () => {
  const HEADINGS = "# 一级\n\n## 二级\n\n### 三级\n\n#### 四级";

  it("对话里标题整体降两级，顺序保留、最深压到 h6", () => {
    render(<XMarkdown content={HEADINGS} components={chatMarkdownComponents} />);
    expect(screen.getByRole("heading", { name: "一级" }).tagName).toBe("H3");
    expect(screen.getByRole("heading", { name: "二级" }).tagName).toBe("H4");
    expect(screen.getByRole("heading", { name: "三级" }).tagName).toBe("H5");
    expect(screen.getByRole("heading", { name: "四级" }).tagName).toBe("H6");
  });

  it("文档等非对话场景标题照原样", () => {
    render(<XMarkdown content={HEADINGS} components={markdownComponents} />);
    expect(screen.getByRole("heading", { name: "一级" }).tagName).toBe("H1");
    expect(screen.getByRole("heading", { name: "二级" }).tagName).toBe("H2");
  });
});
