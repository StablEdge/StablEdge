/**
 * 选区浮条的外部入口（右键菜单等）：handleRef 的 openNote / run，以及菜单用的 useCanReferToChat。
 * 浮条自身的按钮与显隐见 EditorSelectionToolbar.test.tsx。
 */
import { useRef, useState } from "react";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { ComposerContent } from "../../chat/composerContent";
import type { SidePanePlacement } from "../../side-ask/sideAsk";
import { EditorSelectionToolbar } from "./EditorSelectionToolbar";
import type {
  EditorSelectionSnapshot,
  EditorSelectionToolbarHandle,
} from "./selectionToolbarTypes";
import { useCanReferToChat } from "./useCanReferToChat";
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

const TOOLBAR = "editor-selection-toolbar";
const RECT = { top: 10, bottom: 26, left: 10, right: 50 };

function snapshot(text: string, anchor: number): EditorSelectionSnapshot<number> {
  return { rect: RECT, text, ref: null, anchor };
}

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

let select: (next: EditorSelectionSnapshot<number> | null) => void = () => undefined;
let handle: { current: EditorSelectionToolbarHandle<number> | null } = { current: null };
const onDone = vi.fn();

function Harness() {
  const [selection, setSelection] = useState<EditorSelectionSnapshot<number> | null>(null);
  select = (next) => act(() => setSelection(next));
  const session = useEditorAnnotationSession<number>("C:/w/a.xlsx");
  const handleRef = useRef<EditorSelectionToolbarHandle<number> | null>(null);
  handle = handleRef;
  return (
    <>
      <span data-testid="count">{session.annotations.length}</span>
      <span data-testid="anchors">{session.annotations.map((item) => item.anchor).join(",")}</span>
      <EditorSelectionToolbar
        selection={selection}
        session={session}
        copy={() => true}
        onDone={onDone}
        handleRef={handleRef}
      />
    </>
  );
}

function count(): string {
  return screen.getByTestId("count").textContent ?? "";
}

function writeNote(note: string) {
  fireEvent.change(screen.getByTestId("editor-annotation-note"), { target: { value: note } });
  fireEvent.click(screen.getByTestId("editor-annotation-submit"));
}

function run(snap: EditorSelectionSnapshot<number>, action: "toChat" | "newChat"): boolean {
  let ran = false;
  act(() => {
    ran = handle.current!.run(snap, action);
  });
  return ran;
}

beforeEach(() => {
  insertIntoComposer.mockClear();
  askContentInSidePane.mockClear();
  onDone.mockClear();
  setPanes(["focused-thread"]);
});

describe("useCanReferToChat", () => {
  it("is true only while a conversation pane can take the reference", () => {
    const { result, rerender } = renderHook(() => useCanReferToChat());
    expect(result.current).toBe(true);

    act(() => setPanes([]));
    rerender();
    expect(result.current).toBe(false);
  });
});

describe("EditorSelectionToolbarHandle.openNote", () => {
  it("opens the note form for the given snapshot without an editor selection", () => {
    render(<Harness />);
    act(() => handle.current!.openNote(snapshot("cell", 7), "annotate"));

    expect(screen.getByTestId("editor-annotation-form")).toHaveTextContent("cell");
    writeNote("n");
    expect(screen.getByTestId("anchors")).toHaveTextContent("7");
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });

  it("with toChat sends after the note is confirmed", () => {
    render(<Harness />);
    act(() => handle.current!.openNote(snapshot("cell", 7), "toChat"));
    writeNote("n");

    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", [
      { kind: "text", text: expect.stringMatching(/^> cell\n.*n$/) },
    ]);
    expect(count()).toBe("0");
  });
});

describe("EditorSelectionToolbarHandle.run", () => {
  it("toChat writes straight into the only conversation, together with collected ones", () => {
    render(<Harness />);
    select(snapshot("alpha", 1));
    fireEvent.click(screen.getByTestId("editor-selection-annotate"));
    writeNote("first");

    expect(run(snapshot("cell", 7), "toChat")).toBe(true);
    expect(insertIntoComposer).toHaveBeenCalledWith("focused-thread", [
      { kind: "text", text: expect.stringMatching(/^> alpha\n.*first$/) },
      { kind: "text", text: "\n" },
      { kind: "text", text: "> cell" },
    ]);
    expect(count()).toBe("0");
    expect(screen.queryByTestId(TOOLBAR)).toBeNull();
  });

  it("toChat returns false and keeps the list when no conversation can take it", () => {
    setPanes([]);
    render(<Harness />);
    expect(run(snapshot("cell", 7), "toChat")).toBe(false);
    expect(count()).toBe("0");
    expect(insertIntoComposer).not.toHaveBeenCalled();
  });

  it("toChat asks which pane at the snapshot when several are open", () => {
    setPanes(["left-thread", "right-thread"]);
    render(<Harness />);
    run(snapshot("cell", 7), "toChat");
    expect(screen.getByTestId("composer-target-choices")).toBeInTheDocument();

    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", expect.any(Array));
    expect(count()).toBe("0");
  });

  it("newChat opens a prefilled chat without sending", () => {
    render(<Harness />);
    expect(run(snapshot("cell", 7), "newChat")).toBe(true);
    expect(askContentInSidePane).toHaveBeenCalledWith([{ kind: "text", text: "> cell" }], {
      mode: "into",
    });
    expect(count()).toBe("0");
  });
});
