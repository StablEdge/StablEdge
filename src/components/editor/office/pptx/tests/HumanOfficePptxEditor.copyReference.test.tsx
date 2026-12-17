/**
 * PPT「复制为对话引用」：copySlideReference 在捕获阶段写好剪贴板后不截断传播，
 * window 上的剪贴板旁路才能记下引用；根节点自己的 onCopy 见到 defaultPrevented 不再覆盖。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OFFICE_REF_MIME } from "../../../../Chat/chatInput";
import {
  FakeDataTransfer,
  stubCopyCommand,
  type CopyCommandStub,
} from "../../../../../test/copyCommandStub";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { DEFAULT_SLIDE_WIDTH_EMU, SLIDE_CANVAS_WIDTH_PX } from "../constants";
import { NO_SELECTION } from "../editing/pptxSelection";
import { HumanOfficePptxEditor } from "../ui/HumanOfficePptxEditor";
import { deckFixture, slideFixture, textShapeFixture } from "./pptxFixtures";

// 本文件不初始化 i18n：菜单文案就是键名。
const EMU_PER_PX = DEFAULT_SLIDE_WIDTH_EMU / SLIDE_CANVAS_WIDTH_PX;
const VIEWPORT_PX = 2000;
const SLIDE = 0;
const BOX_PX = { left: 100, top: 50, width: 200, height: 60 };
const IN_BLANK = { clientX: 650, clientY: 300 };
const PLAIN_MIME = "text/plain";

const DECK = deckFixture([
  slideFixture(SLIDE, [
    textShapeFixture("title", {
      xEmu: BOX_PX.left * EMU_PER_PX,
      yEmu: BOX_PX.top * EMU_PER_PX,
      cxEmu: BOX_PX.width * EMU_PER_PX,
      cyEmu: BOX_PX.height * EMU_PER_PX,
    }),
  ]),
]);

let stub: CopyCommandStub;
let root: HTMLElement | null = null;

function renderEditor() {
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
  root = document.querySelector<HTMLElement>("[data-doc-paging-focus-root]");
  if (!scroller || !root) throw new Error("editor not rendered");
  Object.defineProperty(scroller, "clientWidth", { value: VIEWPORT_PX });
  Object.defineProperty(scroller, "clientHeight", { value: VIEWPORT_PX });
  return { scroller, root };
}

beforeEach(() => {
  // copy 事件派发到编辑器根节点上：既验证冒泡到 window，也验证根节点 onCopy 不覆盖。
  stub = stubCopyCommand(() => root ?? document.body);
});

afterEach(() => {
  stub.restore();
  root = null;
});

describe("PPTX copy as chat reference", () => {
  it("lets the copy event bubble to window with the reference written", async () => {
    const seen = vi.fn<(event: Event) => void>();
    window.addEventListener("copy", seen);
    try {
      const { scroller } = renderEditor();
      fireEvent.contextMenu(scroller, IN_BLANK);
      fireEvent.click(screen.getByText("office.pptx.contextMenu.copySlide"));
      await waitFor(() => expect(seen).toHaveBeenCalledTimes(1));
    } finally {
      window.removeEventListener("copy", seen);
    }
    const data = stub.lastData();
    const raw = data?.getData(OFFICE_REF_MIME) ?? "";
    expect(JSON.parse(raw)).toMatchObject({ locator: { kind: "pptx", slideIndex: SLIDE } });
    expect(data?.getData(PLAIN_MIME)).not.toBe("");
  });

  it("keeps the plain Ctrl+C path on the editor root writing the reference", () => {
    const { root: editorRoot } = renderEditor();
    const seen = vi.fn<(event: Event) => void>();
    window.addEventListener("copy", seen);
    try {
      fireEvent.keyDown(editorRoot, { key: "c", ctrlKey: true });
    } finally {
      window.removeEventListener("copy", seen);
    }
    expect(seen).toHaveBeenCalledTimes(1);
    expect(stub.lastData()?.getData(OFFICE_REF_MIME)).not.toBe("");
  });

  it("root onCopy writes the reference for a native copy event", () => {
    const { root: editorRoot } = renderEditor();
    const data = dispatchCopy(editorRoot, null);
    expect(data.getData(OFFICE_REF_MIME)).not.toBe("");
  });

  it("root onCopy leaves a clipboard written earlier in the capture phase alone", () => {
    const { root: editorRoot } = renderEditor();
    const data = dispatchCopy(editorRoot, EARLIER_TEXT);
    expect(data.getData(PLAIN_MIME)).toBe(EARLIER_TEXT);
    expect(data.types).not.toContain(OFFICE_REF_MIME);
  });
});

const EARLIER_TEXT = "written by someone else";

/** 直接派发 copy；`earlier` 非空时先在 document 捕获阶段写好并 preventDefault（同右键菜单的复制）。 */
function dispatchCopy(target: HTMLElement, earlier: string | null): FakeDataTransfer {
  const data = new FakeDataTransfer();
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  const claim = (e: Event) => {
    if (earlier === null) return;
    e.preventDefault();
    data.setData(PLAIN_MIME, earlier);
  };
  document.addEventListener("copy", claim, true);
  try {
    target.dispatchEvent(event);
  } finally {
    document.removeEventListener("copy", claim, true);
  }
  return data;
}
