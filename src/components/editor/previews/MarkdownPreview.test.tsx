import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";
import { joinAnnotations } from "../../../features/editor/markdown-annotations/annotationFormat";

const ANNOTATED = joinAnnotations("# Overview\n\nImportant sentence here.\n", [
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

describe("MarkdownPreview", () => {
  it("builds a clickable outline after markdown headings render", async () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    render(<MarkdownPreview content={"# Overview\n\n## Details\n\nBody"} />);

    const outline = await screen.findByRole("navigation", { name: "Markdown headings" });
    expect(outline).toHaveTextContent("Overview");
    expect(outline).toHaveTextContent("Details");

    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    await waitFor(() =>
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" }),
    );
  });

  it("tags headings added later without waiting for the next animation frame", async () => {
    // 不让 rAF 跑：外部组件在自己的下一帧里按序号查标题，序号必须在 DOM 变化时就已打好。
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 0);
    const { container } = render(<MarkdownPreview content={"# Overview\n\nBody"} />);
    await screen.findByText("Body");
    const late = document.createElement("h2");
    late.textContent = "Appendix";
    container.querySelector("article")!.appendChild(late);

    await waitFor(() => expect(late.dataset.markdownHeadingIndex).toBe("1"));
    expect(late.id).toBe("markdown-heading-1");
    raf.mockRestore();
  });

  it("hides the annotation block from the body and lists notes in the floating panel", async () => {
    const { container } = render(<MarkdownPreview content={ANNOTATED} path="docs/guide.md" />);

    await screen.findByText("Important sentence here.");
    const article = container.querySelector("article")!;
    expect(article.textContent).not.toContain("Needs a source");
    expect(article.innerHTML).not.toContain("stabledge:annotations");

    fireEvent.click(screen.getByRole("button", { name: /annotations\.fabLabel|1/ }));
    const panel = await screen.findByTestId("annotation-panel");
    expect(panel).toHaveTextContent("Needs a source");
    // 只读预览（未传 onContentChange）不提供删除。
    expect(panel.querySelector('[aria-label="annotations.delete"]')).toBeNull();
  });

  it("writes the annotation block back when a note is deleted", async () => {
    const onContentChange = vi.fn();
    render(
      <MarkdownPreview content={ANNOTATED} path="guide.md" onContentChange={onContentChange} />,
    );
    await screen.findByText("Important sentence here.");

    fireEvent.click(screen.getByRole("button", { name: /annotations\.fabLabel|1/ }));
    const panel = await screen.findByTestId("annotation-panel");
    fireEvent.click(panel.querySelector('[aria-label="annotations.delete"]')!);

    expect(onContentChange).toHaveBeenCalledWith("# Overview\n\nImportant sentence here.\n");
  });
});
