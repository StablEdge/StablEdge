/** 文档编辑保护在编辑总装里生效：单段提交、跨段检查、立即写入操作、强制修订模式。 */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { SetStateAction } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OfficeSaveOutcome } from "../../../office-save/useOfficeEditSession";
import { clearAllDocxHistory } from "../../history/docxHistoryStore";
import type { DocxHistorySessionLike } from "../../history/useDocxHistory";
import type { DocxModel } from "../../model/docxModel";
import { DOCX_EDIT_MODE, DOCX_PROTECTION_EDIT } from "../../model/docxProtection";
import { DOCX_RANGE_EDIT_ERROR, type DocxRange } from "../../selection/docxSelectionTypes";
import { DOCX_REVIEW_NOTICE_TONE } from "../../ui/review/useDocxReviewActions";
import { useDocxReviewEditing } from "../../ui/review/useDocxReviewEditing";
import { docWith } from "../__fixtures__/docxReviewActionsFixtures";
import { paragraph, run } from "../__fixtures__/docxReviewFixtures";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

const PATH = "C:/w/protected.docx";
const BASE = "data:application/docx;base64,QkFTRQ==";
const RANGE: DocxRange = {
  start: { paragraphId: "p0", offset: 1 },
  end: { paragraphId: "p1", offset: 1 },
};

function docProtected(edit: string | null): DocxModel {
  const doc: DocxModel = {
    ...docWith([]),
    blocks: [paragraph("p0", [run("r0", "Hello")]), paragraph("p1", [run("r1", "World")])],
  };
  return edit ? { ...doc, protection: { edit } } : doc;
}

function sessionOf(model: DocxModel): DocxHistorySessionLike {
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

function mount(edit: string | null) {
  const session = sessionOf(docProtected(edit));
  const hook = renderHook(() => useDocxReviewEditing(PATH, session, vi.fn(), []));
  return { session, hook };
}

afterEach(() => {
  cleanup();
  clearAllDocxHistory();
});

describe("useDocxReviewEditing under document protection", () => {
  it("without protection: full policy, range edits allowed", () => {
    const { hook } = mount(null);
    expect(hook.result.current.policy.mode).toBe(DOCX_EDIT_MODE.FULL);
    expect(hook.result.current.editing.policy?.mode).toBe(DOCX_EDIT_MODE.FULL);
    expect(hook.result.current.checkRange(RANGE)).toBeNull();
  });

  it("read-only: paragraph commits are dropped and range edits refused as READ_ONLY", () => {
    const { session, hook } = mount(DOCX_PROTECTION_EDIT.READ_ONLY);
    act(() => hook.result.current.onParagraphChange("p0", "Hello world"));
    expect(session.setModel).not.toHaveBeenCalled();
    expect(hook.result.current.checkRange(RANGE)?.code).toBe(DOCX_RANGE_EDIT_ERROR.READ_ONLY);
    const outcome = hook.result.current.onRangeEdit(RANGE, ["x"]);
    expect(outcome).toMatchObject({ ok: false, code: DOCX_RANGE_EDIT_ERROR.READ_ONLY });
    expect(session.setModel).not.toHaveBeenCalled();
  });

  it("read-only: immediate writes are blocked with a notice and never reach the disk", async () => {
    const { session, hook } = mount(DOCX_PROTECTION_EDIT.READ_ONLY);
    let ok = true;
    await act(async () => {
      ok = await hook.result.current.editing.run({
        kind: "resolve",
        commentId: "c1",
        done: true,
      });
    });
    expect(ok).toBe(false);
    expect(session.save).not.toHaveBeenCalled();
    expect(hook.result.current.notice).toEqual({
      tone: DOCX_REVIEW_NOTICE_TONE.ERROR,
      text: "office.docx.protection.blocked",
    });
  });

  it("comments only: range edits refused, revision decisions blocked", async () => {
    const { hook } = mount(DOCX_PROTECTION_EDIT.COMMENTS);
    expect(hook.result.current.checkRange(RANGE)?.code).toBe(DOCX_RANGE_EDIT_ERROR.READ_ONLY);
    let ok = true;
    await act(async () => {
      ok = await hook.result.current.editing.run({ kind: "acceptAll" });
    });
    expect(ok).toBe(false);
  });

  it("tracked only: revision mode is forced on even though the user never turned it on", () => {
    const { hook } = mount(DOCX_PROTECTION_EDIT.TRACKED_CHANGES);
    expect(hook.result.current.revisionMode).toBe(true);
    expect(hook.result.current.editing.revisionMode).toBe(true);
    act(() => hook.result.current.setRevisionMode(false));
    expect(hook.result.current.revisionMode).toBe(true);
    expect(hook.result.current.checkRange(RANGE)).toBeNull();
  });
});
