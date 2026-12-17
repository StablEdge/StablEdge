import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerContent } from "../../chat/composerContent";
import type { ComposerTarget } from "../../chat/composerTargets";
import type { MarkdownAnnotation } from "./annotationFormat";
import type { AnnotationReference } from "./annotationReference";
import { useAnnotationSendStore } from "./annotationSendStore";
import { AnnotationSendBar } from "./AnnotationSendBar";

const sendToThread = vi.fn((_threadId: string, _content: string) => "sent" as const);
const insertIntoComposer = vi.fn((_threadId: string, _content: ComposerContent) => true);
let targets: ComposerTarget[] = [];

vi.mock("../../chat/sendToThread", () => ({
  sendToThread: (threadId: string, content: string) => sendToThread(threadId, content),
}));
vi.mock("../../chat/composerInsert", () => ({
  insertIntoComposer: (threadId: string, content: ComposerContent) =>
    insertIntoComposer(threadId, content),
}));
vi.mock("../../chat/composerTargets", () => ({ useComposerTargets: () => targets }));

function note(id: string, answered = false): MarkdownAnnotation {
  return {
    id,
    color: "yellow",
    quote: id,
    prefix: "",
    suffix: "",
    note: "",
    createdAt: "",
    replies: answered ? [{ id: `r-${id}`, role: "agent", text: "ok", createdAt: "" }] : [],
  };
}

const ANNOTATIONS = [note("a-1"), note("a-2", true), note("a-3")];

function refFor(ids: readonly string[]): AnnotationReference {
  return {
    file: "D:/doc.md",
    blockLines: [10, 14],
    threads: ids.map((id, index) => ({
      id,
      lines: [11 + index, 11 + index],
      askLine: 11 + index,
      targetLines: null,
    })),
  };
}

function renderBar(props: { picked?: string[]; blockedReason?: string | null } = {}) {
  const toReference = vi.fn(refFor);
  const onSent = vi.fn();
  render(
    <AnnotationSendBar
      annotations={ANNOTATIONS}
      picked={props.picked ?? []}
      onSent={onSent}
      blockedReason={props.blockedReason ?? null}
      toReference={toReference}
    />,
  );
  return { toReference, onSent, button: screen.getByTestId("annotation-send") };
}

describe("AnnotationSendBar", () => {
  beforeEach(() => {
    sendToThread.mockClear();
    insertIntoComposer.mockClear();
    targets = [{ threadId: "t1", title: "One", pane: 1, focused: true }];
    useAnnotationSendStore.setState({ mode: "send", scope: "all", pendingOnly: true });
  });

  it("sends only awaiting threads as an annotations marker by default", () => {
    const { toReference, onSent, button } = renderBar();
    fireEvent.click(button);
    expect(toReference).toHaveBeenCalledWith(["a-1", "a-3"]);
    expect(sendToThread).toHaveBeenCalledTimes(1);
    const [threadId, content] = sendToThread.mock.calls[0];
    expect(threadId).toBe("t1");
    expect(content.startsWith("<annotations:{")).toBe(true);
    expect(onSent).toHaveBeenCalled();
  });

  it("stays faded until hovered or focused so it does not cover the document", () => {
    renderBar();
    const bar = screen.getByTestId("annotation-send-bar");
    expect(bar).toHaveClass("opacity-30", "hover:opacity-100", "focus-within:opacity-100");
  });

  it("includes answered threads when pendingOnly is off", () => {
    useAnnotationSendStore.setState({ pendingOnly: false });
    const { toReference, button } = renderBar();
    fireEvent.click(button);
    expect(toReference).toHaveBeenCalledWith(["a-1", "a-2", "a-3"]);
  });

  it("quotes the picked threads into the focused composer in reference mode", () => {
    useAnnotationSendStore.setState({ mode: "reference", scope: "pick" });
    const { button } = renderBar({ picked: ["a-2"] });
    fireEvent.click(button);
    expect(sendToThread).not.toHaveBeenCalled();
    expect(insertIntoComposer).toHaveBeenCalledWith("t1", [
      { kind: "annotationRef", ref: refFor(["a-2"]) },
    ]);
  });

  it("is disabled when nothing is picked, the file is unsaved, or no chat is open", () => {
    useAnnotationSendStore.setState({ scope: "pick" });
    const picked = renderBar();
    expect(picked.button).toBeDisabled();
    cleanup();

    useAnnotationSendStore.setState({ scope: "all" });
    const unsaved = renderBar({ blockedReason: "unsaved" });
    expect(unsaved.button).toBeDisabled();
    expect(unsaved.button).toHaveAttribute("title", "unsaved");
    cleanup();

    targets = [];
    const noChat = renderBar();
    expect(noChat.button).toBeDisabled();
    fireEvent.click(noChat.button);
    expect(sendToThread).not.toHaveBeenCalled();
  });
});
