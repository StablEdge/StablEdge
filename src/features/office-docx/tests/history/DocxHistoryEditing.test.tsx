/** 撤销 / 重做的工具栏按钮显隐与禁用；段落提交只在文字有变化时入撤销栈。 */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { SetStateAction } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import { DOCX_REVIEW_VIEW } from "../../constants";
import {
  DOCX_HISTORY_ENTRY,
  clearAllDocxHistory,
  getDocxHistory,
} from "../../history/docxHistoryStore";
import type { DocxHistorySessionLike } from "../../history/useDocxHistory";
import type { DocxModel } from "../../model/docxModel";
import type { DocxReviewEditing } from "../../ui/review/docxReviewContext";
import { DocxReviewToolbar, type DocxHistoryControls } from "../../ui/review/DocxReviewToolbar";
import { useDocxReviewEditing } from "../../ui/review/useDocxReviewEditing";
import { docWith } from "../__fixtures__/docxReviewActionsFixtures";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

vi.mock("../../../editor/pending-edits/usePendingEditTarget", () => ({
  usePendingEditTarget: () => ({ change: undefined }),
}));

const PATH = "C:/w/history-ui.docx";
const BASE = "data:application/docx;base64,QkFTRQ==";
const UNDO_LABEL = "office.docx.history.undo";
const REDO_LABEL = "office.docx.history.redo";

function historyMock(overrides: Partial<DocxHistoryControls> = {}): DocxHistoryControls {
  return {
    canUndo: false,
    canRedo: false,
    undo: vi.fn(async () => true),
    redo: vi.fn(async () => true),
    ...overrides,
  };
}

function renderToolbar(history: DocxHistoryControls | undefined, busy = false) {
  const editing: DocxReviewEditing = {
    revisionMode: false,
    busy,
    author: "我",
    revisionOf: () => undefined,
    run: vi.fn(async () => true),
  };
  render(
    <DocxReviewToolbar
      path={PATH}
      view={DOCX_REVIEW_VIEW.MARKUP}
      revisions={[]}
      editing={editing}
      onRevisionModeChange={vi.fn()}
      defaultAuthor="默认名"
      onAuthorChange={vi.fn()}
      notice={null}
      scrollRootRef={{ current: document.body }}
      history={history}
    />,
  );
}

const button = (label: string) => screen.queryByRole("button", { name: label });

afterEach(() => {
  cleanup();
  clearAllDocxHistory();
});

describe("toolbar undo / redo", () => {
  it("shows both buttons greyed out when there is nothing to undo / redo", () => {
    renderToolbar(historyMock());
    expect(button(UNDO_LABEL)).toBeDisabled();
    expect(button(REDO_LABEL)).toBeDisabled();
  });

  it("renders neither button without the history prop", () => {
    renderToolbar(undefined);
    expect(button(UNDO_LABEL)).toBeNull();
    expect(button(REDO_LABEL)).toBeNull();
  });

  it("enables each button only when that direction is available and calls it", () => {
    const history = historyMock({ canUndo: true });
    renderToolbar(history);
    const undo = button(UNDO_LABEL);
    expect(undo).toBeEnabled();
    expect(undo).toHaveAttribute("title", "office.docx.history.undoTitle");
    fireEvent.click(undo!);
    expect(history.undo).toHaveBeenCalledTimes(1);
    expect(button(REDO_LABEL)).toBeDisabled();
    fireEvent.click(button(REDO_LABEL)!);
    expect(history.redo).not.toHaveBeenCalled();
    cleanup();
    const redoOnly = historyMock({ canRedo: true });
    renderToolbar(redoOnly);
    expect(button(REDO_LABEL)).toBeEnabled();
    fireEvent.click(button(REDO_LABEL)!);
    expect(redoOnly.redo).toHaveBeenCalledTimes(1);
    expect(button(UNDO_LABEL)).toBeDisabled();
    fireEvent.click(button(UNDO_LABEL)!);
    expect(redoOnly.undo).not.toHaveBeenCalled();
  });

  it("disables both while a write / undo is running", () => {
    renderToolbar(historyMock({ canUndo: true, canRedo: true }), true);
    expect(button(UNDO_LABEL)).toBeDisabled();
    expect(button(REDO_LABEL)).toBeDisabled();
  });
});

function editingSession(model: DocxModel): DocxHistorySessionLike {
  const s: DocxHistorySessionLike = {
    dirty: false,
    baseDataUrl: BASE,
    original: model,
    model,
    saving: false,
    save: vi.fn(async (): Promise<OfficeSaveOutcome> => ({ ok: true, result: null })),
    noteWritten: vi.fn(),
    rebase: vi.fn(),
    setModel: vi.fn((next: SetStateAction<DocxModel | null>) => {
      s.model = typeof next === "function" ? next(s.model) : next;
    }),
  };
  return s;
}

describe("paragraph commits", () => {
  const doc: DocxModel = { ...docWith([]), blocks: [paragraph("p0", [run("r0", "Hello")])] };

  function mountEditing() {
    const session = editingSession(doc);
    const hook = renderHook(() => useDocxReviewEditing(PATH, session, vi.fn(), []));
    return { session, hook };
  }

  it("does not touch the model or the stack when the text did not change", () => {
    const { session, hook } = mountEditing();
    act(() => hook.result.current.onParagraphChange("p0", "Hello"));
    act(() => hook.result.current.onParagraphChange("missing", "x"));
    expect(session.setModel).not.toHaveBeenCalled();
    expect(getDocxHistory(PATH).undo).toEqual([]);
  });

  it("records a changed paragraph as one text entry on the current base", () => {
    const { session, hook } = mountEditing();
    act(() => hook.result.current.onParagraphChange("p0", "Hello world"));
    expect(session.setModel).toHaveBeenCalledTimes(1);
    const [entry] = getDocxHistory(PATH).undo;
    expect(entry).toMatchObject({ kind: DOCX_HISTORY_ENTRY.TEXT, base: BASE, before: doc });
    expect(entry?.kind === DOCX_HISTORY_ENTRY.TEXT && entry.after).toBe(session.model);
    hook.rerender();
    expect(hook.result.current.history.canUndo).toBe(true);
    expect(hook.result.current.history.canRedo).toBe(false);
  });

  it("chains consecutive commits on the latest model even before React re-renders", () => {
    const { hook } = mountEditing();
    act(() => {
      hook.result.current.onParagraphChange("p0", "Hello world");
      hook.result.current.onParagraphChange("p0", "Hello world!");
    });
    const [first, second] = getDocxHistory(PATH).undo;
    expect(second?.kind === DOCX_HISTORY_ENTRY.TEXT && second.before).toBe(
      first?.kind === DOCX_HISTORY_ENTRY.TEXT && first.after,
    );
  });
});
