import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";
import { joinAnnotations } from "../../../features/editor/markdown-annotations/annotationFormat";
import { PROGRESSIVE_MIN_CHARS } from "./constants";

// 分块逻辑保留原实现，只把「显示进度」换成测试可控的状态：块一次全部挂上，complete 由测试切换。
const reveal = vi.hoisted(() => ({ complete: false }));
vi.mock("./progressiveMarkdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./progressiveMarkdown")>()),
  useProgressiveReveal: () => ({ shown: Number.POSITIVE_INFINITY, complete: reveal.complete }),
}));

const FILLER = Array.from(
  { length: Math.ceil(PROGRESSIVE_MIN_CHARS / 60) + 1 },
  (_, i) => `Filler paragraph ${i} ${"lorem ".repeat(8)}`,
).join("\n\n");
const BODY = `# Overview\n\nImportant sentence here.\n\n${FILLER}\n\n## Tail\n\nThe end.\n`;
const DOC = joinAnnotations(BODY, [
  {
    id: "a-1",
    color: "blue",
    quote: "Important sentence",
    prefix: "",
    suffix: " here.",
    note: "Needs a source",
    createdAt: "",
    replies: [],
  },
]);

describe("MarkdownPreview while a large document is still being revealed", () => {
  const scrollIntoView = vi.fn();

  beforeEach(() => {
    reveal.complete = false;
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  it("queues an outline jump until every chunk is shown", async () => {
    const { rerender } = render(<MarkdownPreview content={DOC} />);
    await screen.findByRole("navigation", { name: "Markdown headings" });

    fireEvent.click(await screen.findByRole("button", { name: "Tail" }));
    expect(scrollIntoView).not.toHaveBeenCalled();

    reveal.complete = true;
    rerender(<MarkdownPreview content={DOC} />);
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" }),
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("keeps annotation locate buttons disabled until the reveal completes", async () => {
    const { rerender } = render(<MarkdownPreview content={DOC} path="docs/big.md" />);
    await screen.findByText("Important sentence here.");

    fireEvent.click(screen.getByRole("button", { name: /annotations\.fabLabel|1/ }));
    const panel = await screen.findByTestId("annotation-panel");
    const locate = () => panel.querySelector("li > button") as HTMLButtonElement;
    expect(locate()).toHaveTextContent("Needs a source");
    expect(locate()).toBeDisabled();

    reveal.complete = true;
    rerender(<MarkdownPreview content={DOC} path="docs/big.md" />);
    await waitFor(() => expect(locate()).toBeEnabled());
  });

  it("reports reveal completion exactly once", async () => {
    const onRevealComplete = vi.fn();
    const { rerender } = render(
      <MarkdownPreview content={DOC} onRevealComplete={onRevealComplete} />,
    );
    await screen.findByText("Important sentence here.");
    expect(onRevealComplete).not.toHaveBeenCalled();

    reveal.complete = true;
    rerender(<MarkdownPreview content={DOC} onRevealComplete={onRevealComplete} />);
    rerender(<MarkdownPreview content={DOC} onRevealComplete={onRevealComplete} />);
    await waitFor(() => expect(onRevealComplete).toHaveBeenCalledTimes(1));
    expect(onRevealComplete).toHaveBeenCalledTimes(1);
  });
});
