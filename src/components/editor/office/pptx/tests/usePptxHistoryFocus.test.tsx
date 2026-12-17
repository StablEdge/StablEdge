/**
 * usePptxHistory 走完一步之后焦点在哪：按钮点到变灰要回到画布；还能继续点时留在按钮上；
 * 焦点落在页面上按快捷键时顺手带回画布。只用不写盘的改动步，不碰磁盘。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OFFICE_EDITOR_ATTR } from "../../../../../features/office-save/constants";
import { clearAllPptxHistory } from "../history/pptxHistoryStore";
import { usePptxHistory } from "../history/usePptxHistory";
import type { PptxModel } from "../model/pptxModel";
import { FILE_A, PATH, deck, pushEdit } from "./pptxHistoryHost";

const FIRST = deck("first");
const SECOND = deck("second");
const THIRD = deck("third");
const NAMES = new Map<PptxModel | null, string>([
  [FIRST, "first"],
  [SECOND, "second"],
  [THIRD, "third"],
]);
const PAGE_TESTID = "page";
const noop = () => {};

/** 和真编辑器一样的骨架：工具栏两个按钮 + 画布一侧（撤销钩子的根节点）里一个可聚焦的容器。 */
function Harness({ start }: { start: PptxModel }) {
  const [model, setModel] = useState<PptxModel | null>(start);
  const history = usePptxHistory(
    PATH,
    {
      model,
      baseDataUrl: FILE_A,
      dirty: true,
      saving: false,
      setModel,
      noteWritten: noop,
      rebase: noop,
    },
    noop,
  );
  return (
    <div {...{ [OFFICE_EDITOR_ATTR]: "" }} onKeyDownCapture={history.onKeyDownCapture}>
      <button
        type="button"
        disabled={!history.canUndo || history.busy}
        onClick={() => void history.undo()}
      >
        undo
      </button>
      <button
        type="button"
        disabled={!history.canRedo || history.busy}
        onClick={() => void history.redo()}
      >
        redo
      </button>
      <div ref={history.rootRef}>
        <div data-testid={PAGE_TESTID} tabIndex={0}>
          {NAMES.get(model)}
        </div>
      </div>
    </div>
  );
}

const page = () => screen.getByTestId(PAGE_TESTID);
const button = (name: string) => screen.getByRole("button", { name });
/** 等这一步做完、重渲染和它后面的焦点检查都落地。 */
async function settled(text: string) {
  await waitFor(() => expect(page()).toHaveTextContent(text));
  await act(async () => {});
}

beforeEach(() => clearAllPptxHistory());
afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
});

describe("usePptxHistory 走完一步后的焦点", () => {
  it("撤销按钮点到变灰：焦点回到画布，不留在变灰的按钮上", async () => {
    pushEdit(FIRST, SECOND);
    render(<Harness start={SECOND} />);
    button("undo").focus();
    fireEvent.click(button("undo"));
    await settled("first");
    expect(button("undo")).toBeDisabled();
    await waitFor(() => expect(document.activeElement).toBe(page()));
  });

  it("重做按钮点到变灰：同样回到画布", async () => {
    pushEdit(FIRST, SECOND);
    render(<Harness start={SECOND} />);
    button("undo").focus();
    fireEvent.click(button("undo"));
    await settled("first");
    button("redo").focus();
    fireEvent.click(button("redo"));
    await settled("second");
    expect(button("redo")).toBeDisabled();
    await waitFor(() => expect(document.activeElement).toBe(page()));
  });

  it("还有可撤的：焦点留在按钮上，可以接着点", async () => {
    pushEdit(FIRST, SECOND);
    pushEdit(SECOND, THIRD);
    render(<Harness start={THIRD} />);
    button("undo").focus();
    fireEvent.click(button("undo"));
    await settled("second");
    expect(button("undo")).toBeEnabled();
    expect(document.activeElement).toBe(button("undo"));
  });

  it("焦点在画布上按 Ctrl+Z：撤销后焦点不动", async () => {
    pushEdit(FIRST, SECOND);
    render(<Harness start={SECOND} />);
    page().focus();
    fireEvent.keyDown(page(), { key: "z", ctrlKey: true });
    await settled("first");
    expect(document.activeElement).toBe(page());
  });

  it("焦点落在页面上（点过本编辑器）按 Ctrl+Z：照样撤销，焦点带回画布", async () => {
    pushEdit(FIRST, SECOND);
    render(<Harness start={SECOND} />);
    fireEvent.pointerDown(page());
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    await settled("first");
    expect(document.activeElement).toBe(page());
  });

  it("这一步期间用户去了别处：不把焦点抢回来", async () => {
    pushEdit(FIRST, SECOND);
    render(
      <>
        <Harness start={SECOND} />
        <input aria-label="chat" />
      </>,
    );
    button("undo").focus();
    fireEvent.click(button("undo"));
    screen.getByRole("textbox", { name: "chat" }).focus();
    await settled("first");
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "chat" }));
  });
});
