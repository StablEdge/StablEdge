/**
 * PPT 右键「引用到对话」：有可写的输入框时把整页引用直接交给插入通道；
 * 没有时退回复制到剪贴板，画布角落给出结果提示。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OFFICE_REF_MIME } from "../../../../Chat/chatInput";
import { stubCopyCommand, type CopyCommandStub } from "../../../../../test/copyCommandStub";
import {
  registerComposerReferenceInserter,
  type ComposerReferenceInserter,
} from "../../../../../platform/composerReferenceInsert";
import { OFFICE_REFERENCE_NOTICE_TEST_ID } from "../../../../../features/office-editor/shared/chat-reference/OfficeReferenceNotice";
import {
  OFFICE_REFERENCE_RESULT,
  OFFICE_REFERENCE_TO_CHAT_KEY,
} from "../../../../../features/office-editor/shared/chat-reference/officeChatReference";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { NO_SELECTION } from "../editing/pptxSelection";
import { HumanOfficePptxEditor } from "../ui/HumanOfficePptxEditor";
import { deckFixture, slideFixture, textShapeFixture } from "./pptxFixtures";

// 本文件不初始化 i18n：菜单文案就是键名。
const VIEWPORT_PX = 2000;
const SLIDE = 0;
const IN_BLANK = { clientX: 650, clientY: 300 };

const TITLE_BOX = { xEmu: 0, yEmu: 0, cxEmu: 1_000_000, cyEmu: 500_000 };

const DECK = deckFixture([slideFixture(SLIDE, [textShapeFixture("title", TITLE_BOX)])]);

let stub: CopyCommandStub;
let unregister: (() => void) | null = null;

function referSlideFromMenu() {
  render(
    <div {...{ [OFFICE_EDITOR_ATTR]: "" }}>
      <HumanOfficePptxEditor
        model={DECK}
        currentSlideIndex={SLIDE}
        selection={NO_SELECTION}
        zoom={1}
        onSelectSlide={vi.fn()}
        onSelect={vi.fn()}
        onZoomChange={vi.fn()}
        path="D:/deck.pptx"
        workspaceRoot={null}
        onCommitParagraph={vi.fn()}
        contextMenu={{}}
      />
    </div>,
  );
  const scroller = screen.getByTestId("pptx-canvas").parentElement?.parentElement;
  if (!scroller) throw new Error("editor not rendered");
  Object.defineProperty(scroller, "clientWidth", { value: VIEWPORT_PX });
  Object.defineProperty(scroller, "clientHeight", { value: VIEWPORT_PX });
  fireEvent.contextMenu(scroller, IN_BLANK);
  fireEvent.click(screen.getByText(OFFICE_REFERENCE_TO_CHAT_KEY));
}

function noticeResult(): string | null {
  return screen.getByTestId(OFFICE_REFERENCE_NOTICE_TEST_ID).getAttribute("data-result");
}

beforeEach(() => {
  stub = stubCopyCommand();
});

afterEach(() => {
  unregister?.();
  unregister = null;
  stub.restore();
});

describe("PPTX reference in chat", () => {
  it("inserts the slide reference into the composer", async () => {
    const inserter = vi.fn<ComposerReferenceInserter>(() => true);
    unregister = registerComposerReferenceInserter(inserter);

    referSlideFromMenu();

    await waitFor(() => expect(inserter).toHaveBeenCalledTimes(1));
    expect(inserter).toHaveBeenCalledWith({
      kind: "officeRef",
      ref: expect.objectContaining({
        kind: "pptx",
        locator: expect.objectContaining({ kind: "pptx", slideIndex: SLIDE }),
      }),
    });
    expect(stub.lastData()).toBeNull();
    await waitFor(() => expect(noticeResult()).toBe(OFFICE_REFERENCE_RESULT.REFERENCED));
  });

  it("falls back to copying the reference when no composer can take it", async () => {
    unregister = registerComposerReferenceInserter(() => false);

    referSlideFromMenu();

    await waitFor(() => expect(stub.lastData()).not.toBeNull());
    const raw = stub.lastData()?.getData(OFFICE_REF_MIME) ?? "";
    expect(JSON.parse(raw)).toMatchObject({ locator: { kind: "pptx", slideIndex: SLIDE } });
    await waitFor(() => expect(noticeResult()).toBe(OFFICE_REFERENCE_RESULT.COPIED));
  });
});
