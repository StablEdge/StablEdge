import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownPreview } from "./MarkdownPreview";
import { PROGRESSIVE_MIN_CHARS } from "./constants";
import { useEditorStore } from "../../../stores/editorStore";
import { setOwnerFlash } from "../../../features/editor/markdown-annotations/annotationHighlights";

// 只把「显示进度」换成测试可控：大文档的块一次全部挂上，complete 由测试切换；小文档照常直接完成。
const reveal = vi.hoisted(() => ({ complete: false }));
vi.mock("./progressiveMarkdown", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./progressiveMarkdown")>()),
  useProgressiveReveal: (_total: number, enabled: boolean) => ({
    shown: Number.POSITIVE_INFINITY,
    complete: enabled ? reveal.complete : true,
  }),
}));
vi.mock(
  "../../../features/editor/markdown-annotations/annotationHighlights",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../features/editor/markdown-annotations/annotationHighlights")
      >();
    return { ...actual, setOwnerFlash: vi.fn(actual.setOwnerFlash) };
  },
);

const PATH = "D:\\ws\\docs\\Guide.md";
/** 对话里改动定位写进 store 的路径写法可能不同（分隔符、大小写），比较前要归一。 */
const REQUEST_PATH = "d:/ws/docs/guide.md";
const DOC = [
  "# Overview", // 1
  "", // 2
  "First paragraph.", // 3
  "", // 4
  "## Details", // 5
  "", // 6
  "Target sentence lives here.", // 7
  "", // 8
  "Repeat me.", // 9
  "", // 10
  "Repeat me.", // 11
  "",
].join("\n");

const FILLER = Array.from(
  { length: Math.ceil(PROGRESSIVE_MIN_CHARS / 60) + 1 },
  (_, i) => `Filler paragraph ${i} ${"lorem ".repeat(8)}`,
).join("\n\n");
const BIG_DOC = `# Overview\n\nImportant sentence here.\n\n${FILLER}\n\n## Tail\n\nThe end.\n`;
const BIG_TARGET_LINE = BIG_DOC.split("\n").indexOf("The end.") + 1;

const scrollTo = vi.fn();

function requestReveal(line: number, nonce: number, path = REQUEST_PATH) {
  useEditorStore.setState({ revealRequest: { path, startLine: line, endLine: line, nonce } });
}

function flashedRanges(): Range[] {
  return vi
    .mocked(setOwnerFlash)
    .mock.calls.map(([, range]) => range)
    .filter((range): range is Range => range !== null);
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

describe("MarkdownPreview reveal requests", () => {
  beforeEach(() => {
    reveal.complete = false;
    scrollTo.mockReset();
    vi.mocked(setOwnerFlash).mockClear();
    Element.prototype.scrollTo = scrollTo as unknown as Element["scrollTo"];
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 400, 120, 16);
    useEditorStore.setState({ revealRequest: null });
  });

  afterEach(() => {
    useEditorStore.setState({ revealRequest: null });
  });

  it("reveals a request written before the preview mounts", async () => {
    requestReveal(7, 1001);
    render(<MarkdownPreview content={DOC} path={PATH} />);

    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: "smooth" }));
    expect(flashedRanges().map(String)).toEqual(["Target sentence lives here."]);
    // 只闪烁，不改用户选区（否则会弹出划词浮条）。
    expect(window.getSelection()?.rangeCount ?? 0).toBe(0);
  });

  it("reveals a request that arrives after mount, picking the right repeated line", async () => {
    const { container } = render(<MarkdownPreview content={DOC} path={PATH} />);
    await screen.findByText("Target sentence lives here.");
    expect(scrollTo).not.toHaveBeenCalled();

    requestReveal(11, 1002);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    const [range] = flashedRanges();
    const paragraphs = container.querySelectorAll("article p");
    expect(range.toString()).toBe("Repeat me.");
    expect(paragraphs[paragraphs.length - 1].contains(range.startContainer)).toBe(true);
  });

  it("ignores requests for another file", async () => {
    render(<MarkdownPreview content={DOC} path={PATH} />);
    await screen.findByText("Target sentence lives here.");

    requestReveal(7, 1003, "d:/ws/docs/other.md");
    await settle();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(flashedRanges()).toEqual([]);
  });

  it("handles one nonce once, even after a re-render or a remount", async () => {
    const { rerender, unmount } = render(<MarkdownPreview content={DOC} path={PATH} />);
    await screen.findByText("Target sentence lives here.");
    requestReveal(7, 1004);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));

    requestReveal(7, 1004);
    rerender(<MarkdownPreview content={`${DOC}More.\n`} path={PATH} />);
    await settle();
    unmount();
    render(<MarkdownPreview content={DOC} path={PATH} />);
    await screen.findByText("Target sentence lives here.");
    await settle();
    expect(scrollTo).toHaveBeenCalledTimes(1);

    requestReveal(3, 1005);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(2));
  });

  it("waits for a progressively rendered document to complete, then reveals once", async () => {
    requestReveal(BIG_TARGET_LINE, 1006);
    const { rerender } = render(<MarkdownPreview content={BIG_DOC} path={PATH} />);
    await screen.findByText("The end.");
    await settle();
    expect(scrollTo).not.toHaveBeenCalled();

    reveal.complete = true;
    rerender(<MarkdownPreview content={BIG_DOC} path={PATH} />);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    rerender(<MarkdownPreview content={BIG_DOC} path={PATH} />);
    await settle();
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(flashedRanges().map(String)).toEqual(["The end."]);
  });
});
