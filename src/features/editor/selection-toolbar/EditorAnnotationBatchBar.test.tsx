/**
 * 待提交标注底栏：有标注才出现；「引用到当前对话」走输入框写入（多个分屏先选），「新建对话处理」
 * 走新建同项目对话预填（不发送），两者成功后清空；「清空」直接清掉。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { useComposerInsertRegistry } from "../../chat/composerInsert";
import type { ComposerContent } from "../../chat/composerContent";
import type { SidePanePlacement } from "../../side-ask/sideAsk";
import { EditorAnnotationBatchBar } from "./EditorAnnotationBatchBar";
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

const BAR = "editor-annotation-batch-bar";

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

function Harness() {
  const session = useEditorAnnotationSession<number>("C:/w/a.pptx");
  return (
    <>
      <span data-testid="count">{session.annotations.length}</span>
      <button
        type="button"
        data-testid="add"
        onClick={() =>
          session.add({
            anchor: session.annotations.length,
            ref: null,
            quote: `quote ${session.annotations.length}`,
            note: "note",
            color: "yellow",
          })
        }
      />
      <EditorAnnotationBatchBar session={session} />
    </>
  );
}

function renderWith(annotations: number) {
  render(<Harness />);
  for (let i = 0; i < annotations; i += 1) fireEvent.click(screen.getByTestId("add"));
}

function count(): string {
  return screen.getByTestId("count").textContent ?? "";
}

beforeEach(() => {
  insertIntoComposer.mockClear();
  askContentInSidePane.mockClear();
  setPanes(["focused-thread"]);
});

describe("EditorAnnotationBatchBar", () => {
  it("only shows up when there are annotations", () => {
    renderWith(0);
    expect(screen.queryByTestId(BAR)).toBeNull();

    fireEvent.click(screen.getByTestId("add"));
    fireEvent.click(screen.getByTestId("add"));
    expect(screen.getByTestId(BAR)).toHaveTextContent("selectionToolbar.batch.count");
  });

  it("references every annotation in the current chat and clears them", () => {
    renderWith(2);
    fireEvent.click(screen.getByTestId("editor-annotation-batch-to-chat"));

    expect(insertIntoComposer).toHaveBeenCalledTimes(1);
    const [threadId, content] = insertIntoComposer.mock.calls[0]!;
    expect(threadId).toBe("focused-thread");
    expect(content).toEqual([
      { kind: "text", text: expect.stringMatching(/^> quote 0\n.*note$/) },
      { kind: "text", text: "\n" },
      { kind: "text", text: expect.stringMatching(/^> quote 1\n.*note$/) },
    ]);
    expect(count()).toBe("0");
    expect(screen.getByTestId(BAR)).toHaveTextContent("annotations.send.feedback.referenced");
  });

  it("asks which pane first when several conversations are open", () => {
    setPanes(["left-thread", "right-thread"]);
    renderWith(1);
    fireEvent.click(screen.getByTestId("editor-annotation-batch-to-chat"));

    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(screen.getByTestId("composer-target-choices")).toBeInTheDocument();
    fireEvent.click(screen.getByText("2"));
    expect(insertIntoComposer).toHaveBeenCalledWith("right-thread", expect.any(Array));
    expect(count()).toBe("0");
  });

  it("cannot reference into a chat when no conversation pane is open", () => {
    setPanes([]);
    renderWith(1);
    expect(screen.getByTestId("editor-annotation-batch-to-chat")).toBeDisabled();
    expect(screen.getByTestId("editor-annotation-batch-new-chat")).toBeEnabled();
  });

  it("opens a new chat in the same project, prefilled and not sent", () => {
    renderWith(2);
    fireEvent.click(screen.getByTestId("editor-annotation-batch-new-chat"));

    expect(askContentInSidePane).toHaveBeenCalledTimes(1);
    const [content, placement] = askContentInSidePane.mock.calls[0]!;
    expect(placement).toEqual({ mode: "into" });
    expect(content).toHaveLength(3);
    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(count()).toBe("0");
    expect(screen.getByTestId(BAR)).toHaveTextContent("selectionToolbar.feedback.newChat");
  });

  it("keeps the annotations when the new chat could not be opened", () => {
    askContentInSidePane.mockReturnValueOnce(false);
    renderWith(2);
    fireEvent.click(screen.getByTestId("editor-annotation-batch-new-chat"));

    expect(count()).toBe("2");
    expect(screen.getByTestId(BAR)).toHaveTextContent("selectionToolbar.feedback.failed");
  });

  it("clear drops every annotation without sending", () => {
    renderWith(2);
    fireEvent.click(screen.getByTestId("editor-annotation-batch-clear"));

    expect(count()).toBe("0");
    expect(screen.queryByTestId(BAR)).toBeNull();
    expect(insertIntoComposer).not.toHaveBeenCalled();
    expect(askContentInSidePane).not.toHaveBeenCalled();
  });
});
