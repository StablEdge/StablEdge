import { describe, expect, it, vi } from "vitest";

import {
  OFFICE_SAVE_CONFLICT_REASON,
  OfficeSaveConflictError,
  type OfficeSaveConflictReason,
} from "../../../../../features/office-save/officeSaveConflict";
import {
  PPTX_COMMENT_FAILURE,
  runPptxCommentIntent,
  type PptxCommentDeps,
  type PptxCommentIntent,
  type PptxCommentSessionPort,
} from "../comments/pptxCommentFlow";

const BASE = "data:application/octet-stream;base64,AAAA";
const HASH = "base-hash";
const PATH = "deck.pptx";
const INTENT: PptxCommentIntent = { kind: "delete", slideIndex: 0, commentId: "c1" };

function sessionPort(): PptxCommentSessionPort {
  return {
    flush: async () => {},
    isDirty: () => false,
    baseDataUrl: () => BASE,
    save: async () => ({ ok: true, result: null }),
    noteWritten: () => {},
    rebase: vi.fn(),
  };
}

function depsWith(write: PptxCommentDeps["write"]): PptxCommentDeps {
  return {
    readDisk: async () => BASE,
    versionHashes: async () => [HASH],
    hash: async () => HASH,
    write,
    parse: vi.fn(),
  };
}

const rejectWith =
  (error: unknown): PptxCommentDeps["write"] =>
  () =>
    Promise.reject(error);

describe("runPptxCommentIntent：写入时的保存冲突", () => {
  it.each<OfficeSaveConflictReason>([
    OFFICE_SAVE_CONFLICT_REASON.CANCELLED,
    OFFICE_SAVE_CONFLICT_REASON.RELOADED,
  ])("用户在冲突弹窗里选了 %s：静默中止，不入栈、不 rebase", async (reason) => {
    const session = sessionPort();
    const onWrite = vi.fn();
    const outcome = await runPptxCommentIntent(
      INTENT,
      session,
      depsWith(rejectWith(new OfficeSaveConflictError(reason, PATH))),
      onWrite,
    );
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_COMMENT_FAILURE.CANCELLED });
    expect(onWrite).not.toHaveBeenCalled();
    expect(session.rebase).not.toHaveBeenCalled();
  });

  it("版本点写入遇到冲突取消：同样静默中止", async () => {
    const deps = {
      ...depsWith(
        rejectWith(new OfficeSaveConflictError(OFFICE_SAVE_CONFLICT_REASON.CANCELLED, PATH)),
      ),
      versionHashes: async () => [],
    };
    const outcome = await runPptxCommentIntent(INTENT, sessionPort(), deps);
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_COMMENT_FAILURE.CANCELLED });
  });

  it("其他写盘错误照旧报写入失败", async () => {
    const error = new Error("io");
    const outcome = await runPptxCommentIntent(INTENT, sessionPort(), depsWith(rejectWith(error)));
    expect(outcome).toMatchObject({ ok: false, reason: PPTX_COMMENT_FAILURE.WRITE_FAILED, error });
  });
});
