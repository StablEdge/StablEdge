import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { COLLAPSE_DURATION_MS } from "../../shared/ui/Collapse";
import { THINK_COLLAPSE_HOLD_MS } from "../../features/chat/turn-fold/useLazyMount";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("./ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => (
    <div data-testid="chat-markdown">{content}</div>
  ),
}));

vi.mock("./useStreamingReveal", () => ({
  useStreamingReveal: (content: string) => ({ text: content, revealing: false }),
}));
vi.mock("./chatCards", () => ({ ToolCallBlock: () => null }));
vi.mock("./chatCards/ToolCallCards", () => ({ CollapsibleToolCallGroup: () => null }));

const { AssistantThinkingBlock } = await import("./MessageRenderBlocks");

const LONG = Array.from({ length: 40 }, (_, i) => `第 ${i} 行 **重点** ${"思考".repeat(10)}`).join(
  "\n",
);

describe("思考块", () => {
  it("思考中默认收起，只显示末尾纯文本预览，不渲染 Markdown", () => {
    render(<AssistantThinkingBlock content={LONG} isThinking />);

    expect(screen.queryByTestId("chat-markdown")).toBeNull();
    const preview = screen.getByTestId("thinking-tail-preview");
    expect(preview.textContent).toContain("第 39 行 重点");
    expect(preview.textContent).not.toContain("第 0 行 ");
  });

  it("新出的字单独成段淡入，已显示的段保持不重播", () => {
    const { rerender } = render(<AssistantThinkingBlock content="先想一下" isThinking />);
    const first = screen.getByText("先想一下");
    rerender(<AssistantThinkingBlock content="先想一下，再动手" isThinking />);

    const spans = screen.getByTestId("thinking-tail-preview").querySelectorAll(".sd-fade-in");
    expect(Array.from(spans, (span) => span.textContent)).toEqual(["先想一下", "，再动手"]);
    expect(spans[0]).toBe(first);
  });

  it("点开标题后完整渲染并隐藏预览", () => {
    vi.useFakeTimers();
    render(<AssistantThinkingBlock content={LONG} isThinking />);

    fireEvent.click(screen.getByText("tool.thinkingActive"));
    expect(screen.getByTestId("chat-markdown")).toBeTruthy();
    // 预览先收起（高度过渡），动画结束后才卸载。
    expect(screen.getByTestId("thinking-tail-preview").closest("[data-state]")).toHaveAttribute(
      "data-state",
      "closed",
    );
    act(() => vi.advanceTimersByTime(COLLAPSE_DURATION_MS));
    expect(screen.queryByTestId("thinking-tail-preview")).toBeNull();
    vi.useRealTimers();
  });

  it("思考结束后只留标题", () => {
    vi.useFakeTimers();
    const { rerender } = render(<AssistantThinkingBlock content={LONG} isThinking />);
    rerender(<AssistantThinkingBlock content={LONG} isThinking={false} />);
    act(() => vi.advanceTimersByTime(COLLAPSE_DURATION_MS));

    expect(screen.queryByTestId("thinking-tail-preview")).toBeNull();
    expect(screen.queryByTestId("chat-markdown")).toBeNull();
    vi.useRealTimers();
  });

  it("思考中点开后，思考结束仍保持展开", () => {
    vi.useFakeTimers();
    const { rerender } = render(<AssistantThinkingBlock content={LONG} isThinking />);
    fireEvent.click(screen.getByText("tool.thinkingActive"));
    rerender(<AssistantThinkingBlock content={LONG} isThinking={false} />);
    act(() => vi.advanceTimersByTime(THINK_COLLAPSE_HOLD_MS));

    expect(screen.getByText("tool.thinking")).toBeTruthy();
    expect(screen.getByTestId("chat-markdown")).toBeTruthy();
    vi.useRealTimers();
  });
});
