/**
 * Office 编辑器选区浮条：五个按钮、写备注、连标后一起交出去、多个分屏先选；以及跟随选区显隐
 * （useHeldSelection：Esc 收起后同一个选区不再弹，写备注时冻结）。
 */
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerContent } from "../../chat/composerContent";
import type { SidePanePlacement } from "../../side-ask/sideAsk";
import { EditorSelectionToolbar } from "./EditorSelectionToolbar";
import type { EditorSelectionSnapshot } from "./selectionToolbarTypes";
import {
  annotate,
  copy,
  count,
  onDone,
  setPanes,
  snapshot,
  TOOLBAR,
} from "./selectionToolbarTestUtils";
import { useEditorAnnotationSession } from "./useEditorAnnotationSession";

const insertIntoComposer = vi.fn((_threadId: string, _content: ComposerContent) => true);
const askContentInSidePane = vi.fn(
  (_content: ComposerContent, _placement?: SidePanePlacement) => true,
);

vi.mock("../../chat/composerInsert", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat/composerInsert")>()),
  insertIntoComposer: (threadId: string, content: ComposerContent) =>
    insertIntoComposer(threadId, content),
}));
vi.mock("../../side-ask/sideAsk", () => ({
  askContentInSidePane: (content: ComposerContent, placement?: SidePanePlacement) =>
    askContentInSidePane(content, placement),
  useCanSplitAside: () => true,
}));

let select: (next: EditorSelectionSnapshot<number> | null) => void = () => undefined;

function Harness() {
  const [selection, setSelection] = useState<EditorSelectionSnapshot<number> | null>(null);
  select = (next) => act(() => setSelection(next));
  const session = useEditorAnnotationSession<number>("C:/w/a.docx");
  return (
    <>
      <span data-testid="count">{session.annotations.length}</span>
      <span data-testid="anchors">{session.annotations.map((item) => item.anchor).join(",")}</span>
      <EditorSelectionToolbar selection={selection} session={session} copy={copy} onDone={onDone} />
    </>
  );
}

beforeEach(() => {
  insertIntoComposer.mockClear();
  askContentInSidePane.mockClear();
  copy.mockClear();
  onDone.mockClear();
  setPanes(["focused-thread"]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("EditorSelectionToolbar", () => {
  it("shows the five actions for a new selection, quote right after copy", () => {
    render(<Harness />);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();

    select(snapshot("beta", 1));
    const buttons = Array.from(screen.getByTestId(TOOLBAR).querySelectorAll("button"));
    expect(buttons.map((button) => button.dataset.testid)).toEqual([
      "editor-selection-copy",
      "editor-selection-quote-to-chat",
      "editor-selection-annotate",
      "editor-selection-annotate-to-chat",
      "editor-selection-annotate-new-chat",
    ]);
    expect(screen.getByTestId("editor-selection-quote-to-chat")).toHaveTextContent(
      "office.reference.toChat",
    );
  });

  it("hides quote and annotate-to-chat when no conversation pane can take it", () => {
    setPanes([]);
    render(<Harness />);
    select(snapshot("beta", 1));
    expect(screen.queryByTestId("editor-selection-quote-to-chat")).toBeNull();
    expect(screen.queryByTestId("editor-selection-annotate-to-chat")).toBeNull();
    expect(screen.getByTestId("editor-selection-annotate-new-chat")).toBeInTheDocument();
  });

  it("quote-to-chat writes only this selection and keeps the collected annotations", () => {
    render(<Harness />);
    select(snapshot("alpha", 1));
    annotate("editor-selection-annotate", "first");
    select(snapshot("beta", 2));
    fireEvent.click(screen.getByTestId("editor-selection-quote-to-chat"));

    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", [
      { kind: "text", text: "> beta" },
    ]);
    expect(count()).toBe("1");
    expect(screen.getByTestId("anchors")).toHaveTextContent("1");
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
    expect(askContentInSidePane).not.toHaveBeenCalled();
  });

  it("quote-to-chat asks which pane first and still keeps the collected annotations", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness />);
    select(snapshot("alpha", 1));
    annotate("editor-selection-annotate", "first");
    select(snapshot("beta", 2));
    fireEvent.click(screen.getByTestId("editor-selection-quote-to-chat"));

    expect(insertIntoComposer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", [
      { kind: "text", text: "> beta" },
    ]);
    expect(count()).toBe("1");
  });

  it("copies through the editor and closes after the feedback", () => {
    vi.useFakeTimers();
    render(<Harness />);
    select(snapshot("beta", 1));

    fireEvent.click(screen.getByTestId("editor-selection-copy"));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId(TOOLBAR)).toHaveTextContent("chat:selection.copied");
    act(() => {
      vi.runAllTimers();
    });
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });

  it("keeps the toolbar open when the editor reports the copy failed", () => {
    copy.mockReturnValueOnce(false);
    render(<Harness />);
    select(snapshot("beta", 1));

    fireEvent.click(screen.getByTestId("editor-selection-copy"));
    expect(screen.getByTestId(TOOLBAR)).not.toHaveTextContent("chat:selection.copied");
  });

  it("collects annotations without sending anything", () => {
    render(<Harness />);
    select(snapshot("beta", 1));
    annotate("editor-selection-annotate", "fix");

    expect(count()).toBe("1");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(askContentInSidePane).not.toHaveBeenCalled();
  });

  it("cancelling the note form adds nothing", () => {
    render(<Harness />);
    select(snapshot("beta", 1));
    fireEvent.click(screen.getByTestId("editor-selection-annotate"));
    fireEvent.keyDown(screen.getByTestId("editor-annotation-note"), { key: "Escape" });

    expect(count()).toBe("0");
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });

  it("annotate-to-chat sends the collected annotations with the new one, then clears", () => {
    render(<Harness />);
    select(snapshot("alpha", 1));
    annotate("editor-selection-annotate", "first");
    select(snapshot("beta", 2));
    annotate("editor-selection-annotate-to-chat", "second");

    expect(insertIntoComposer).toHaveBeenCalledTimes(1);
    const [threadId, content] = insertIntoComposer.mock.calls[0]!;
    expect(threadId).toBe("focused-thread");
    expect(content).toEqual([
      { kind: "text", text: expect.stringMatching(/^> alpha\n.*first$/) },
      { kind: "text", text: "\n" },
      { kind: "text", text: expect.stringMatching(/^> beta\n.*second$/) },
    ]);
    expect(count()).toBe("0");
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it("asks which pane to write into when several conversations are open", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness />);
    select(snapshot("beta", 1));
    annotate("editor-selection-annotate-to-chat", "note");

    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-target-choices")).toBeInTheDocument();
    // 选分屏期间编辑器的选区没了也不收起。
    select(null);
    expect(screen.getByTestId("composer-target-choices")).toBeInTheDocument();

    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", expect.any(Array));
    expect(count()).toBe("0");
  });

  it("annotate-and-new-chat opens a prefilled chat in the same project without sending", () => {
    render(<Harness />);
    select(snapshot("alpha", 1));
    annotate("editor-selection-annotate", "first");
    select(snapshot("beta", 2));
    annotate("editor-selection-annotate-new-chat", "");

    expect(askContentInSidePane).toHaveBeenCalledTimes(1);
    const [content, placement] = askContentInSidePane.mock.calls[0]!;
    expect(placement).toEqual({ mode: "into" });
    expect(content).toEqual([
      { kind: "text", text: expect.stringMatching(/^> alpha\n.*first$/) },
      { kind: "text", text: "\n" },
      { kind: "text", text: "> beta" },
    ]);
    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(count()).toBe("0");
  });

  it("keeps the collected annotations when the new chat could not be opened", () => {
    askContentInSidePane.mockReturnValueOnce(false);
    render(<Harness />);
    select(snapshot("beta", 1));
    annotate("editor-selection-annotate-new-chat", "note");

    expect(count()).toBe("1");
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });
});

describe("useHeldSelection (through the toolbar)", () => {
  it("Escape hides it and the same selection does not pop up again", () => {
    render(<Harness />);
    const first = snapshot("beta", 1);
    select(first);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();

    select(null);
    select(first);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();

    select(snapshot("beta", 1));
    expect(screen.getByTestId(TOOLBAR)).toBeInTheDocument();
  });

  it("a pointer press outside hides it, inside does not", () => {
    render(<Harness />);
    select(snapshot("beta", 1));
    fireEvent.pointerDown(screen.getByTestId("editor-selection-copy"));
    expect(screen.getByTestId(TOOLBAR)).toBeInTheDocument();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });

  it("follows the editor: cleared selection hides, new selection shows", () => {
    render(<Harness />);
    select(snapshot("beta", 1));
    select(null);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
    select(snapshot("gamma", 3));
    expect(screen.getByTestId(TOOLBAR)).toBeInTheDocument();
  });

  it("stays frozen on the original selection while the note form is open", () => {
    render(<Harness />);
    select(snapshot("beta", 1));
    fireEvent.click(screen.getByTestId("editor-selection-annotate"));
    select(snapshot("other", 9));
    select(null);
    expect(screen.getByTestId("editor-annotation-form")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("editor-annotation-submit"));
    expect(screen.getByTestId("anchors")).toHaveTextContent("1");
  });
});
