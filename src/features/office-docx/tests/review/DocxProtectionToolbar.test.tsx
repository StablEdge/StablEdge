/** 审阅工具栏在文档编辑保护下：提示、修订开关、全部接受 / 拒绝、新建批注。 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DocxRevision } from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW } from "../../constants";
import { DOCX_PROTECTION_EDIT, docxEditPolicy } from "../../model/docxProtection";
import type { DocxReviewEditing } from "../../ui/review/docxReviewContext";
import { DocxReviewToolbar } from "../../ui/review/DocxReviewToolbar";
import type { DocxProtectedCopy } from "../../ui/review/useDocxProtectedCopy";

vi.mock("react-i18next", () => {
  const t = (key: string, options?: object) =>
    options ? `${key}:${JSON.stringify(options)}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "zh-CN" } }) };
});

vi.mock("../../../editor/pending-edits/usePendingEditTarget", () => ({
  usePendingEditTarget: () => ({ change: undefined }),
}));

const REV: DocxRevision = { key: "rev1", kind: "ins", id: "1", author: "张三", paragraphId: "p0" };

function renderWith(edit: string | null, protectedCopy?: DocxProtectedCopy) {
  const editing: DocxReviewEditing = {
    revisionMode: edit === DOCX_PROTECTION_EDIT.TRACKED_CHANGES,
    busy: false,
    author: "我",
    revisionOf: () => undefined,
    run: vi.fn(async () => true),
    policy: docxEditPolicy(edit ? { edit } : null),
    protectedCopy,
  };
  render(
    <DocxReviewToolbar
      path="C:/w/a.docx"
      view={DOCX_REVIEW_VIEW.MARKUP}
      revisions={[REV]}
      editing={editing}
      onRevisionModeChange={vi.fn()}
      defaultAuthor="默认名"
      onAuthorChange={vi.fn()}
      notice={null}
      scrollRootRef={{ current: document.body }}
    />,
  );
}

function bulkButton(key: string): HTMLElement {
  return screen.getByText(key).closest("button")!;
}

const BODY_ID = "docx-protection-test-body";

/** 「新建批注」只在正文同段有选区时出现：造一个正文段落、选中其中的字，并触发 selectionchange。 */
function selectBodyText() {
  const page = document.createElement("div");
  page.id = BODY_ID;
  page.setAttribute("data-docx-page", "");
  page.innerHTML = `<p data-docx-block-id="p0"><span>甲乙丙</span></p>`;
  document.body.appendChild(page);
  const text = page.querySelector("span")!.firstChild!;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, 2);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.getElementById(BODY_ID)?.remove();
});

describe("review toolbar under document protection", () => {
  it("shows no badge and keeps everything enabled without protection", () => {
    renderWith(null);
    expect(document.querySelector("[data-docx-protection]")).toBeNull();
    expect(screen.getByRole("switch")).not.toBeDisabled();
    expect(bulkButton("office.docx.review.acceptAll")).not.toBeDisabled();
    expect(screen.queryByText("office.docx.review.newComment")).toBeNull();
    selectBodyText();
    expect(bulkButton("office.docx.review.newComment")).not.toBeDisabled();
  });

  it("read-only: badge, switch off-limits, no bulk decisions, no new comment", () => {
    renderWith(DOCX_PROTECTION_EDIT.READ_ONLY);
    expect(screen.getByText("office.docx.protection.readOnly")).toBeTruthy();
    expect(screen.getByRole("switch")).toBeDisabled();
    expect(bulkButton("office.docx.review.acceptAll")).toBeDisabled();
    expect(bulkButton("office.docx.review.rejectAll")).toBeDisabled();
    selectBodyText();
    expect(screen.queryByText("office.docx.review.newComment")).toBeNull();
  });

  it("comments only: badge and new comment, no revision decisions", () => {
    renderWith(DOCX_PROTECTION_EDIT.COMMENTS);
    expect(screen.getByText("office.docx.protection.commentsOnly")).toBeTruthy();
    expect(screen.queryByText("office.docx.review.newComment")).toBeNull();
    selectBodyText();
    expect(bulkButton("office.docx.review.newComment")).not.toBeDisabled();
    expect(bulkButton("office.docx.review.acceptAll")).toBeDisabled();
  });

  it("tracked only: revision mode forced on and locked, no revision decisions", () => {
    renderWith(DOCX_PROTECTION_EDIT.TRACKED_CHANGES);
    expect(screen.getByText("office.docx.protection.trackedOnly")).toBeTruthy();
    const toggle = screen.getByRole("switch");
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(bulkButton("office.docx.review.rejectAll")).toBeDisabled();
  });

  it("offers 「复制一份来改」 next to the badge and runs it on click", () => {
    const make = vi.fn(async () => {});
    renderWith(DOCX_PROTECTION_EDIT.READ_ONLY, { copying: false, make });
    const button = bulkButton("office.docx.protection.copy");
    expect(button).toHaveAttribute("title", "office.docx.protection.copyHint");
    fireEvent.click(button);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it("disables the copy button while copying, and hides it without protection", () => {
    const make = vi.fn(async () => {});
    renderWith(DOCX_PROTECTION_EDIT.COMMENTS, { copying: true, make });
    expect(bulkButton("office.docx.protection.copy")).toBeDisabled();
    cleanup();
    renderWith(null, { copying: false, make });
    expect(screen.queryByText("office.docx.protection.copy")).toBeNull();
  });
});
