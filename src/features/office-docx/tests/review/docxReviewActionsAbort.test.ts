/**
 * runDocxReviewIntent 的冲突与失败中止：磁盘冲突、自动保存失败、修订已不存在、写入失败。
 * 写入流程 / 版本点的用例在 docxReviewActions.test.ts。
 */
import { describe, expect, it, vi } from "vitest";

import { DOCX_REVIEW_FAILURE, runDocxReviewIntent } from "../../ui/review/docxReviewActions";
import { REV_A, REV_B, URL_V1, docWith, fakeEnv } from "../__fixtures__/docxReviewActionsFixtures";

describe("runDocxReviewIntent — conflicts and aborts", () => {
  it("aborts on a disk conflict without saving or writing", async () => {
    const env = fakeEnv({ original: docWith([REV_A]), docs: {}, disk: URL_V1, dirty: true });
    const outcome = await runDocxReviewIntent({ kind: "acceptAll" }, env.session, env.deps);

    expect(outcome).toEqual(
      expect.objectContaining({ ok: false, reason: DOCX_REVIEW_FAILURE.CONFLICT }),
    );
    expect(env.session.save).not.toHaveBeenCalled();
    expect(env.deps.write).not.toHaveBeenCalled();
  });

  it("aborts the whole operation when the auto-save fails (no op is sent)", async () => {
    const env = fakeEnv({
      original: docWith([REV_A]),
      docs: {},
      dirty: true,
      save: async () => ({ ok: false, error: "磁盘已满" }),
    });
    const outcome = await runDocxReviewIntent(
      { kind: "accept", revision: REV_A },
      env.session,
      env.deps,
    );

    expect(outcome).toEqual(
      expect.objectContaining({
        ok: false,
        reason: DOCX_REVIEW_FAILURE.SAVE_FAILED,
        detail: "磁盘已满",
      }),
    );
    expect(env.deps.write).not.toHaveBeenCalled();
    expect(env.session.rebase).not.toHaveBeenCalled();
  });

  it("reports a stale revision instead of writing when it no longer exists", async () => {
    const env = fakeEnv({ original: docWith([REV_B]), docs: {} });
    const outcome = await runDocxReviewIntent(
      { kind: "accept", revision: REV_A },
      env.session,
      env.deps,
    );
    expect(outcome).toEqual(
      expect.objectContaining({ ok: false, reason: DOCX_REVIEW_FAILURE.NOT_FOUND }),
    );
    expect(env.deps.write).not.toHaveBeenCalled();
  });

  it("surfaces write errors and does not rebase on a model", async () => {
    const env = fakeEnv({ original: docWith([]), docs: {} });
    vi.mocked(env.deps.write).mockRejectedValueOnce(new Error("boom"));
    const outcome = await runDocxReviewIntent(
      { kind: "deleteComment", commentId: "c9" },
      env.session,
      env.deps,
    );
    expect(outcome).toEqual(
      expect.objectContaining({ ok: false, reason: DOCX_REVIEW_FAILURE.WRITE_FAILED }),
    );
    expect(env.session.rebase).not.toHaveBeenCalled();
  });
});
