/** 文档编辑保护 → 编辑策略：按 Word「限制编辑」的规则放开或拦住各类操作。 */
import { describe, expect, it } from "vitest";

import {
  DOCX_EDIT_MODE,
  DOCX_FULL_EDIT_POLICY,
  DOCX_PROTECTION_EDIT,
  docxEditPolicy,
  docxIntentAllowed,
} from "../../model/docxProtection";

const REVISION_KINDS = ["accept", "reject", "acceptAll", "rejectAll"];
const COMMENT_KINDS = ["addComment", "reply", "resolve", "deleteComment"];

describe("docxEditPolicy", () => {
  it("leaves everything open without protection", () => {
    expect(docxEditPolicy(null)).toBe(DOCX_FULL_EDIT_POLICY);
    expect(docxEditPolicy(undefined)).toEqual({
      mode: DOCX_EDIT_MODE.FULL,
      editText: true,
      comment: true,
      decideRevisions: true,
      forceTracked: false,
    });
  });

  it.each([
    [DOCX_PROTECTION_EDIT.READ_ONLY, DOCX_EDIT_MODE.READ_ONLY, false, false, false, false],
    [DOCX_PROTECTION_EDIT.FORMS, DOCX_EDIT_MODE.READ_ONLY, false, false, false, false],
    [DOCX_PROTECTION_EDIT.COMMENTS, DOCX_EDIT_MODE.COMMENTS_ONLY, false, true, false, false],
    [DOCX_PROTECTION_EDIT.TRACKED_CHANGES, DOCX_EDIT_MODE.TRACKED_ONLY, true, true, false, true],
    ["somethingNew", DOCX_EDIT_MODE.READ_ONLY, false, false, false, false],
  ])("w:edit=%s → %s", (edit, mode, editText, comment, decideRevisions, forceTracked) => {
    expect(docxEditPolicy({ edit })).toEqual({
      mode,
      editText,
      comment,
      decideRevisions,
      forceTracked,
    });
  });
});

describe("docxIntentAllowed", () => {
  it("allows every intent without protection, including unknown kinds", () => {
    for (const kind of [...REVISION_KINDS, ...COMMENT_KINDS, "future"]) {
      expect(docxIntentAllowed(DOCX_FULL_EDIT_POLICY, kind)).toBe(true);
    }
  });

  it("read-only blocks everything", () => {
    const policy = docxEditPolicy({ edit: DOCX_PROTECTION_EDIT.READ_ONLY });
    for (const kind of [...REVISION_KINDS, ...COMMENT_KINDS]) {
      expect(docxIntentAllowed(policy, kind)).toBe(false);
    }
  });

  it("comments-only and tracked-only allow comments but not revision decisions", () => {
    for (const edit of [DOCX_PROTECTION_EDIT.COMMENTS, DOCX_PROTECTION_EDIT.TRACKED_CHANGES]) {
      const policy = docxEditPolicy({ edit });
      for (const kind of COMMENT_KINDS) expect(docxIntentAllowed(policy, kind)).toBe(true);
      for (const kind of REVISION_KINDS) expect(docxIntentAllowed(policy, kind)).toBe(false);
    }
  });

  it("an unknown intent kind is not allowed under protection", () => {
    const policy = docxEditPolicy({ edit: DOCX_PROTECTION_EDIT.COMMENTS });
    expect(docxIntentAllowed(policy, "future")).toBe(false);
  });
});
