import { useRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { CodeReference } from "../../../entities/chat";
import type { ComposerContent } from "../../chat/composerContent";
import type { SidePanePlacement } from "../../side-ask/sideAsk";
import { AnnotationSelectionBar } from "./AnnotationSelectionBar";

const insertIntoComposer = vi.fn((_threadId: string, _content: ComposerContent) => true);
const askTextInSidePane = vi.fn(
  (_content: ComposerContent, _placement?: SidePanePlacement) => true,
);

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (threadId: string, content: ComposerContent) =>
    insertIntoComposer(threadId, content),
}));
vi.mock("../../side-ask/sideAsk", () => ({
  askContentInSidePane: (content: ComposerContent, placement?: SidePanePlacement) =>
    askTextInSidePane(content, placement),
  useCanSplitAside: () => true,
}));

const REF: CodeReference = {
  id: "ref-1",
  path: "docs/a.md",
  pathMode: "workspace_relative",
  fileName: "a.md",
  startLine: 3,
  endLine: 3,
  text: "Alpha beta gamma",
  truncated: false,
};

/** 一个或多个对话分屏，第一个是聚焦的分屏，输入框都已挂载。 */
function setPanes(threadIds: string[]) {
  useChatStore.setState({
    chatGroups: threadIds.map((id, index) => ({ id: `g${index}`, tabIds: [id], activeId: id })),
    focusedChatGroupId: "g0",
    activeThreadId: threadIds[0] ?? null,
    openTabIds: threadIds.slice(0, 1),
  });
  useComposerInsertRegistry.setState({
    ids: Object.fromEntries(threadIds.map((id) => [id, true as const])),
  });
}

function Harness({ editable, withRef = false }: { editable: boolean; withRef?: boolean }) {
  const ref = useRef<HTMLElement>(null);
  return (
    <>
      <div id="preview-scroll">
        <article ref={ref}>
          <p id="para">Alpha beta gamma</p>
        </article>
      </div>
      <div id="chat-scroll" />
      <AnnotationSelectionBar
        articleRef={ref}
        referenceFor={withRef ? () => REF : undefined}
        toChatText={(text) => `From a.md:\n> ${text}`}
        onHighlight={editable ? vi.fn() : undefined}
        onAddNote={editable ? vi.fn() : undefined}
      />
    </>
  );
}

function selectWord() {
  const text = document.getElementById("para")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 6);
  range.setEnd(text, 10);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  vi.useFakeTimers();
  fireEvent.pointerUp(document, { button: 0 });
  act(() => {
    vi.runAllTimers();
  });
  vi.useRealTimers();
}

beforeAll(() => {
  // jsdom 没有布局：给 Range 一个固定矩形，让浮条能算出位置。
  Range.prototype.getBoundingClientRect = () => new DOMRect(10, 10, 40, 16);
});

beforeEach(() => {
  insertIntoComposer.mockClear();
  askTextInSidePane.mockClear();
  setPanes(["focused-thread"]);
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

describe("AnnotationSelectionBar", () => {
  it("copies the selection straight into the only conversation's composer", () => {
    render(<Harness editable />);
    selectWord();

    const bar = screen.getByTestId("markdown-selection-toolbar");
    expect(bar).toHaveTextContent("chat:selection.copy");
    expect(bar.querySelectorAll(".sd-annotation-swatch")).toHaveLength(4);

    fireEvent.click(screen.getByText("chat:selection.copyToComposer"));
    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", "From a.md:\n> beta");
    expect(screen.queryByTestId("markdown-selection-toolbar")).toBeNull();
  });

  it("writes a file line reference block when the selection maps to source lines", () => {
    render(<Harness editable withRef />);
    selectWord();

    fireEvent.click(screen.getByText("chat:selection.copyToComposer"));
    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", [
      { kind: "codeRef", ref: REF },
    ]);
  });

  it("asks which pane to copy into when several conversations are open", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness editable />);
    selectWord();

    fireEvent.click(screen.getByText("chat:selection.copyToComposer"));
    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-target-choices")).toHaveTextContent(
      "composerTarget.prompt",
    );
    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", "From a.md:\n> beta");
  });

  it("asks beside which pane to open the side chat when several are open", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness editable={false} />);
    selectWord();

    fireEvent.click(screen.getByText("chat:selection.askAside"));
    expect(screen.getByTestId("composer-target-choices")).toHaveTextContent(
      "chat:composerTarget.askBeside",
    );
    fireEvent.click(screen.getByText("1"));
    expect(askTextInSidePane).toHaveBeenCalledWith("From a.md:\n> beta", {
      threadId: "left-thread",
      mode: "beside",
    });
  });

  it("asks aside with the quoted selection and hides annotation tools when read-only", () => {
    render(<Harness editable={false} />);
    selectWord();

    const bar = screen.getByTestId("markdown-selection-toolbar");
    expect(bar.querySelectorAll(".sd-annotation-swatch")).toHaveLength(0);
    fireEvent.click(screen.getByText("chat:selection.askAside"));
    expect(askTextInSidePane).toHaveBeenCalledWith("From a.md:\n> beta", undefined);
  });

  it("hides when the preview itself scrolls", () => {
    render(<Harness editable />);
    selectWord();

    fireEvent.scroll(document.getElementById("preview-scroll")!);
    expect(screen.queryByTestId("markdown-selection-toolbar")).toBeNull();
  });

  it("keeps the bar when another pane scrolls (chat auto-scroll to a tool card)", () => {
    render(<Harness editable />);
    selectWord();

    fireEvent.scroll(document.getElementById("chat-scroll")!);
    expect(screen.getByTestId("markdown-selection-toolbar")).toBeInTheDocument();
  });

  it("hides conversation actions when no conversation is focused", () => {
    setPanes([]);
    render(<Harness editable />);
    selectWord();

    expect(screen.getByText("chat:selection.copy")).toBeInTheDocument();
    expect(screen.queryByText("chat:selection.copyToComposer")).toBeNull();
    expect(screen.queryByText("chat:selection.askAside")).toBeNull();
  });
});
