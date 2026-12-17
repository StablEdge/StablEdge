/**
 * Q-286-11：一次拿掉 ≥200 字时旧原文进最近草稿环并弹可恢复提示；发送清空、撤销不算；
 * 点「恢复」放回旧原文，恢复前的内容也进环。
 */
import { act, render } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serializeEditable, type AttachedFile } from "../../../components/Chat/chatInput";
import type { UndoToastInput } from "../../../shared/ui/undoToastStore";

const showUndoToast = vi.fn<(input: UndoToastInput) => number>(() => 1);
vi.mock("../../../shared/ui/undoToastStore", () => ({
  showUndoToast: (input: UndoToastInput) => showUndoToast(input),
}));

import { useComposerDraftStore } from "./composerDraftStore";
import { DRAFT_LOSS_MIN_CHARS, DRAFT_LOSS_TOAST_MS, DRAFT_LOSS_TOAST_TEST_ID } from "./constants";
import { listDraftVersions } from "./draftHistoryStorage";
import { markComposerSubmitted, recentDraftsFor } from "./draftLoss";
import { useComposerDraftPersistence } from "./useComposerDraftPersistence";

function Harness({ threadId }: { threadId: string }) {
  const editableRef = useRef<HTMLDivElement | null>(null);
  const [rawText, setRawText] = useState("");
  const [quotedText, setQuotedText] = useState("");
  const [, setAttachedFiles] = useState<AttachedFile[]>([]);
  const syncFromDom = useCallback(() => {
    const text = editableRef.current ? serializeEditable(editableRef.current) : "";
    setRawText(text);
    return text;
  }, []);
  useComposerDraftPersistence({
    enabled: true,
    threadId,
    editableRef,
    rawText,
    quotedText,
    setQuotedText,
    setAttachedFiles,
    syncFromDom,
  });
  return <div ref={editableRef} data-testid="editable" contentEditable onInput={syncFromDom} />;
}

function typeInto(el: HTMLElement, text: string, inputType = "insertText") {
  el.textContent = text;
  act(() => {
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType }));
  });
}

const LONG = "长".repeat(DRAFT_LOSS_MIN_CHARS + 33);

describe("useDraftLossGuard", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerDraftStore.setState({ byKey: {} });
    showUndoToast.mockClear();
  });
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("一次替换 ≥200 字：旧原文进环，弹 8 秒可恢复提示", () => {
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    typeInto(el, LONG);
    typeInto(el, "两枚附件", "insertFromPaste");

    expect(listDraftVersions("t1").map((v) => v.text)).toEqual([LONG]);
    expect(showUndoToast).toHaveBeenCalledTimes(1);
    const toast = showUndoToast.mock.calls[0][0];
    expect(toast.durationMs).toBe(DRAFT_LOSS_TOAST_MS);
    expect(toast.testId).toBe(DRAFT_LOSS_TOAST_TEST_ID);
    expect(toast.actions).toHaveLength(1);
  });

  it("少于 200 字、发送清空、撤销都不算", () => {
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    const short = "短".repeat(DRAFT_LOSS_MIN_CHARS - 1);
    typeInto(el, short);
    typeInto(el, "");
    typeInto(el, LONG);
    markComposerSubmitted(el);
    typeInto(el, "");
    typeInto(el, LONG);
    typeInto(el, "", "historyUndo");

    expect(showUndoToast).not.toHaveBeenCalled();
    expect(listDraftVersions("t1")).toEqual([]);
  });

  it("恢复：放回旧原文，恢复前的内容也进环，且不再弹提示", () => {
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    typeInto(el, LONG);
    const current = `新内容${"新".repeat(DRAFT_LOSS_MIN_CHARS)}`;
    typeInto(el, current);
    expect(showUndoToast).toHaveBeenCalledTimes(1);

    const [restore] = showUndoToast.mock.calls[0][0].actions ?? [];
    expect(restore).toBeDefined();
    act(() => restore?.onSelect());

    expect(serializeEditable(el)).toBe(LONG);
    expect(showUndoToast).toHaveBeenCalledTimes(1);
    expect(listDraftVersions("t1").map((v) => v.text)).toEqual([current, LONG]);
  });

  it("右键菜单按编辑区查得到这个对话的各版", () => {
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    typeInto(el, LONG);
    typeInto(el, "");
    expect(recentDraftsFor(el)?.versions.map((v) => v.text)).toEqual([LONG]);
  });
});
