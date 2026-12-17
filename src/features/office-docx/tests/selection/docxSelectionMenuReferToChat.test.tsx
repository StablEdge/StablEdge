/**
 * 跨段右键菜单「引用到对话」：有可写的输入框时把 office 引用直接交给插入通道；
 * 没有时退回剪贴板（只写纯文字和引用，不带 HTML），工具条提示位给出结果提示。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OFFICE_REF_MIME } from "../../../../components/Chat/chatInput";
import {
  registerComposerReferenceInserter,
  type ComposerReferenceInserter,
} from "../../../../platform/composerReferenceInsert";
import { stubCopyCommand, type CopyCommandStub } from "../../../../test/copyCommandStub";
import { OFFICE_REFERENCE_NOTICE_TEST_ID } from "../../../office-editor/shared/chat-reference/OfficeReferenceNotice";
import { OFFICE_REFERENCE_RESULT } from "../../../office-editor/shared/chat-reference/officeChatReference";
import { DOCX_CLIPBOARD_MIME } from "../../selection/docxSelectionClipboard";
import type { DocxSelectionController } from "../../selection/docxSelectionTypes";
import { useDocxSelectionLayer } from "../../selection/useDocxSelectionLayer";
import { span, THREE } from "../__fixtures__/docxRangeFixtures";

const SCROLL_ROOT = "docx-scroll-root";
const REFER_LABEL = /office\.reference\.toChat/;
const RANGE = span(["p0", 6], ["p2", 4]);

function Harness({ expose }: { expose: (controller: DocxSelectionController) => void }) {
  const scrollRootRef = useRef<HTMLDivElement | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const layer = useDocxSelectionLayer({
    path: "C:/w/a.docx",
    workspaceRoot: "C:/w",
    model: THREE,
    baseModel: THREE,
    scrollRootRef,
    editorRootRef,
    editing: null,
    showNewComment: false,
  });
  expose(layer.controller);
  return (
    <div ref={editorRootRef} tabIndex={-1}>
      <div ref={scrollRootRef} data-testid={SCROLL_ROOT}>
        {layer.overlay}
      </div>
      {layer.notice}
    </div>
  );
}

function referFromMenu() {
  let controller: DocxSelectionController | null = null;
  render(<Harness expose={(value) => (controller = value)} />);
  act(() => {
    expect(controller!.set(RANGE, { focus: true })).toBeNull();
  });
  fireEvent.contextMenu(screen.getByTestId(SCROLL_ROOT), { clientX: 40, clientY: 40 });
  fireEvent.click(screen.getByRole("menuitem", { name: REFER_LABEL }));
}

let stub: CopyCommandStub;
let unregister: (() => void) | null = null;

beforeEach(() => {
  stub = stubCopyCommand();
});

afterEach(() => {
  unregister?.();
  unregister = null;
  stub.restore();
});

describe("docx cross-paragraph menu: reference in chat", () => {
  it("inserts the office reference into the composer", async () => {
    const inserter = vi.fn<ComposerReferenceInserter>(() => true);
    unregister = registerComposerReferenceInserter(inserter);

    referFromMenu();

    await waitFor(() => expect(inserter).toHaveBeenCalledTimes(1));
    expect(inserter).toHaveBeenCalledWith({
      kind: "officeRef",
      ref: expect.objectContaining({
        kind: "docx",
        locator: expect.objectContaining({ kind: "docx", startBlock: 1, endBlock: 3 }),
      }),
    });
    expect(stub.lastData()).toBeNull();
    expect(screen.getByTestId(OFFICE_REFERENCE_NOTICE_TEST_ID)).toHaveAttribute(
      "data-result",
      OFFICE_REFERENCE_RESULT.REFERENCED,
    );
  });

  it("falls back to the clipboard when no composer can take it", async () => {
    unregister = registerComposerReferenceInserter(() => false);

    referFromMenu();

    await waitFor(() => expect(stub.lastData()).not.toBeNull());
    const data = stub.lastData()!;
    expect(data.getData(OFFICE_REF_MIME)).not.toBe("");
    expect(data.types).not.toContain(DOCX_CLIPBOARD_MIME.HTML);
    await waitFor(() =>
      expect(screen.getByTestId(OFFICE_REFERENCE_NOTICE_TEST_ID)).toHaveAttribute(
        "data-result",
        OFFICE_REFERENCE_RESULT.COPIED,
      ),
    );
  });
});
