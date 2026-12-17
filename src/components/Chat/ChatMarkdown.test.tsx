import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const renders: { content: string; streaming: boolean }[] = [];

vi.mock("@ant-design/x-markdown", () => ({
  XMarkdown: ({ content, streaming }: { content: string; streaming?: unknown }) => {
    renders.push({ content, streaming: Boolean(streaming) });
    return (
      <div className="x-markdown" data-streaming={Boolean(streaming)}>
        {content}
      </div>
    );
  },
}));

vi.mock("./markdownConfig", async () => {
  const { createContext } = await import("react");
  return {
    chatMarkdownComponents: {},
    markdownDomPurifyConfig: {},
    StreamingOpenFenceContext: createContext<string | null>(null),
  };
});

vi.mock("./useStreamingReveal", () => ({
  useStreamingReveal: (content: string, streaming: boolean) => ({
    text: content,
    revealing: streaming,
  }),
}));

const { ChatMarkdown } = await import("./ChatMarkdown");

describe("ChatMarkdown", () => {
  beforeEach(() => {
    renders.length = 0;
  });

  it("流式时已定稿的块在后续合帧中不再渲染，只有在写块逐帧渲染", () => {
    const { rerender } = render(<ChatMarkdown content={"第一段\n\n第二"} streaming />);
    rerender(<ChatMarkdown content={"第一段\n\n第二段继续"} streaming />);
    rerender(<ChatMarkdown content={"第一段\n\n第二段继续写完。\n\n第三"} streaming />);

    const frozenFirst = renders.filter((r) => r.content === "第一段\n\n");
    expect(frozenFirst).toHaveLength(1);
    expect(frozenFirst[0].streaming).toBe(false);
    expect(renders.filter((r) => r.content === "第二段继续写完。\n\n")).toHaveLength(1);
    expect(renders.filter((r) => r.streaming).map((r) => r.content)).toEqual([
      "第二",
      "第二段继续",
      "第三",
    ]);
  });

  it("流结束后整段一次渲染", () => {
    const content = "第一段\n\n第二段";
    const { rerender, container } = render(<ChatMarkdown content={content} streaming />);
    renders.length = 0;
    rerender(<ChatMarkdown content={content} />);

    expect(renders).toEqual([{ content, streaming: false }]);
    expect(container.querySelectorAll(".x-markdown")).toHaveLength(1);
  });
});
