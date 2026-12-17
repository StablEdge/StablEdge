/**
 * useDocxHistory 按键用例共用的夹具：假编辑会话、挂载 useDocxReviewActions + useDocxHistory 的宿主组件，
 * 以及在 act 里派发按键 / beforeinput 的辅助函数。
 * 用例分在 useDocxHistoryShortcuts.test.tsx（快捷键判定）和 useDocxHistoryEditor.test.tsx（编辑器内拦截）。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type SetStateAction } from "react";
import { vi } from "vitest";

import type { OfficeSaveOutcome } from "../../../../office-save/useOfficeEditSession";
import { DOCX_HISTORY_DIRECTION, getDocxHistory } from "../../../history/docxHistoryStore";
import { useDocxHistory, type DocxHistorySessionLike } from "../../../history/useDocxHistory";
import type { DocxModel } from "../../../model/docxModel";
import { useDocxReviewActions } from "../../../ui/review/useDocxReviewActions";
import { REV_A, REV_B, docWith } from "../../__fixtures__/docxReviewActionsFixtures";

export const PATH = "C:/w/history.docx";
export const A = "data:application/docx;base64,QQ==";
export const B = "data:application/docx;base64,Qg==";
export const M0 = docWith([]);
export const M1 = docWith([REV_A]);
export const MB = docWith([REV_B]);
export const { UNDO, REDO } = DOCX_HISTORY_DIRECTION;

export const disk = { bytes: B };
const inspect = vi.fn(async (dataUrl: string) => (dataUrl === A ? M0 : MB));

export function fakeSession(
  base: string,
  model: DocxModel,
  original = model,
): DocxHistorySessionLike {
  const s: DocxHistorySessionLike = {
    dirty: model !== original,
    baseDataUrl: base,
    original,
    model,
    saving: false,
    save: vi.fn(async (): Promise<OfficeSaveOutcome> => ({ ok: true, result: null })),
    noteWritten: vi.fn(),
    rebase: vi.fn((dataUrl: string, parsed?: DocxModel) => {
      s.baseDataUrl = dataUrl;
      if (!parsed) return;
      s.original = parsed;
      s.model = parsed;
      s.dirty = false;
    }),
    setModel: vi.fn((next: SetStateAction<DocxModel | null>) => {
      s.model = typeof next === "function" ? next(s.model) : next;
      s.dirty = s.model !== s.original;
    }),
  };
  return s;
}

export const captured: { notice: string | null } = { notice: null };

function Host({
  session,
  onOuterKeyDown,
}: {
  session: DocxHistorySessionLike;
  onOuterKeyDown: () => void;
}) {
  const actions = useDocxReviewActions(PATH, session, inspect);
  const history = useDocxHistory(PATH, session, actions);
  captured.notice = actions.notice?.text ?? null;
  return createElement(
    "div",
    { onKeyDown: onOuterKeyDown },
    createElement(
      "div",
      { ref: history.rootRef, onKeyDownCapture: history.onKeyDownCapture },
      createElement(
        "p",
        { "data-testid": "para", contentEditable: true, suppressContentEditableWarning: true },
        "Hello",
      ),
      createElement("input", { "data-testid": "field", "aria-label": "field" }),
    ),
  );
}

export function mount(session: DocxHistorySessionLike) {
  const outer = vi.fn();
  render(createElement(Host, { session, onOuterKeyDown: outer }));
  return { outer, para: screen.getByTestId("para"), field: screen.getByTestId("field") };
}

export const depth = () => [getDocxHistory(PATH).undo.length, getDocxHistory(PATH).redo.length];
export const ctrl = (key: string, extra: object = {}) => ({ key, ctrlKey: true, ...extra });

/** 在 act 里派发，等撤销 / 重做这一步的异步状态更新落定；返回值 false = 默认行为被拦下。 */
export async function press(target: HTMLElement, init: object): Promise<boolean> {
  let notPrevented = true;
  await act(async () => {
    notPrevented = fireEvent.keyDown(target, init);
  });
  return notPrevented;
}

export async function beforeInput(target: HTMLElement, inputType: string): Promise<boolean> {
  const event = new Event("beforeinput", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "inputType", { value: inputType });
  let notPrevented = true;
  await act(async () => {
    notPrevented = target.dispatchEvent(event);
  });
  return notPrevented;
}
