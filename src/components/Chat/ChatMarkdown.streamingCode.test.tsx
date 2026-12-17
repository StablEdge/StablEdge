import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** 真 XMarkdown 渲染流式代码块：闭合前一直是占位，闭合后整块只高亮一次。 */
const highlighted = vi.hoisted(() => [] as { lang: string; code: string }[]);

vi.mock("katex/dist/katex.min.css", () => ({}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@ant-design/x", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ant-design/x")>()),
  CodeHighlighter: ({ lang, children }: { lang: string; children: string }) => {
    highlighted.push({ lang, code: children });
    return <pre data-testid="highlighted-code">{children}</pre>;
  },
}));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
// 不 mock XMarkdown；只让放字立即完成，流式与否由 `streaming` 决定。
vi.mock("./useStreamingReveal", () => ({
  useStreamingReveal: (content: string, streaming: boolean) => ({
    text: content,
    revealing: streaming,
  }),
}));

const { ChatMarkdown } = await import("./ChatMarkdown");

const WRITING = "status.writingCode";

/** 未闭合围栏逐步变长；其中一帧正文以 `\n\n` 结尾（空行之后下一行还没开始）。 */
function bodyFrames(): string[] {
  return [
    "",
    "echo a",
    "echo a\n",
    "echo a\necho b\n",
    "echo a\necho b\n\n",
    "echo a\necho b\n\necho c\n",
  ];
}

describe.each([
  { name: "无语言", info: "" },
  { name: "bash", info: "bash" },
])("ChatMarkdown 流式代码块（$name）", ({ info }) => {
  beforeEach(() => {
    highlighted.length = 0;
  });

  it("闭合前一直显示占位、不高亮；闭合后整块只高亮一次", () => {
    const open = "```" + info + "\n";
    const frames = bodyFrames();
    const { rerender } = render(<ChatMarkdown content={open + frames[0]} streaming />);
    for (const body of frames.slice(1)) {
      rerender(<ChatMarkdown content={open + body} streaming />);
      expect(highlighted).toEqual([]);
      expect(screen.getByText(WRITING)).toBeInTheDocument();
    }

    const fullBody = frames[frames.length - 1];
    rerender(<ChatMarkdown content={open + fullBody + "```"} streaming />);

    expect(screen.queryByText(WRITING)).toBeNull();
    expect(highlighted.map((entry) => entry.code)).toEqual([fullBody]);
    expect(screen.getByTestId("highlighted-code").textContent).toBe(fullBody);
  });
});
