/**
 * runDocxReviewIntent 的写入流程与版本点：版本点、写后重新解析、key 对齐、先自动保存、单 op；
 * 以及写入目标、修订匹配、哈希口径。冲突 / 失败中止的用例在 docxReviewActionsAbort.test.ts。
 */
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  dataUrlSha256,
  findLatestRevision,
  revisionTargetOf,
  runDocxReviewIntent,
} from "../../ui/review/docxReviewActions";
import {
  REV_A,
  REV_B,
  URL_V0,
  URL_V1,
  docWith,
  fakeEnv,
} from "../__fixtures__/docxReviewActionsFixtures";

describe("runDocxReviewIntent — write flow and version point", () => {
  it("writes a version point first when the current bytes are not in the version history", async () => {
    const env = fakeEnv({ original: docWith([]), docs: { [URL_V0]: docWith([]) }, recorded: [] });
    env.setNextDoc(2, docWith([]));
    const outcome = await runDocxReviewIntent(
      { kind: "resolve", commentId: "c1", done: true },
      env.session,
      env.deps,
    );

    expect(outcome).toEqual({ ok: true, checkpointed: true });
    expect(env.written).toEqual([
      [],
      [{ kind: "docx_set_comment_done", comment_id: "c1", done: true }],
    ]);
    // 操作基于版本点写出的内容，而不是旧基线
    expect(vi.mocked(env.deps.write).mock.calls[1]![0]).toBe("data:application/docx;base64,W1");
    expect(vi.mocked(env.session.rebase).mock.calls[0]).toEqual([
      "data:application/docx;base64,W1",
    ]);
  });

  it("re-inspects the written file and rebases the editor on it", async () => {
    const after = docWith([]);
    const env = fakeEnv({ original: docWith([REV_A]), docs: {} });
    env.setNextDoc(1, after);
    const outcome = await runDocxReviewIntent(
      { kind: "accept", revision: REV_A },
      env.session,
      env.deps,
    );

    expect(outcome).toEqual({ ok: true, checkpointed: false });
    // 第二个参数是 hint：写入前的 model，用来沿用块的稳定 key。
    expect(env.deps.inspect).toHaveBeenCalledWith(
      "data:application/docx;base64,W1",
      docWith([REV_A]),
    );
    expect(env.session.rebase).toHaveBeenLastCalledWith("data:application/docx;base64,W1", after);
    expect(env.session.noteWritten).toHaveBeenCalledTimes(1);
  });

  it("keeps keys aligned across two consecutive single accepts (key from the latest inspect)", async () => {
    const env = fakeEnv({ original: docWith([REV_A, REV_B]), docs: {} });
    // 接受 A 后 B 前移成 rev1
    env.setNextDoc(1, docWith([{ ...REV_B, key: "rev1" }]));
    env.setNextDoc(2, docWith([]));

    await runDocxReviewIntent({ kind: "accept", revision: REV_A }, env.session, env.deps);
    // 第二次即使拿的是旧列表里的 B（key=rev2），也按最新 inspect 匹配成 rev1
    await runDocxReviewIntent({ kind: "accept", revision: REV_B }, env.session, env.deps);

    const ops = env.written.flat();
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ kind: "docx_accept_revision", key: "rev1", id: "1" });
    expect(ops[1]).toMatchObject({ kind: "docx_accept_revision", key: "rev1", id: "2" });
  });

  it("auto-saves pending text first, then re-matches the revision on the saved file", async () => {
    const saved = docWith([{ ...REV_B, key: "rev3" }]);
    const env = fakeEnv({
      original: docWith([REV_A, REV_B]),
      docs: { [URL_V1]: saved },
      dirty: true,
      save: async () => ({ ok: true, result: { dataUrl: URL_V1, byteSize: 1, modifiedMs: 1 } }),
    });
    env.setNextDoc(1, docWith([]));
    const outcome = await runDocxReviewIntent(
      { kind: "reject", revision: REV_B },
      env.session,
      env.deps,
    );

    expect(outcome.ok).toBe(true);
    expect(env.session.save).toHaveBeenCalledTimes(1);
    expect(vi.mocked(env.deps.write).mock.calls[0]![0]).toBe(URL_V1);
    expect(env.written[0]![0]).toMatchObject({
      kind: "docx_reject_revision",
      key: "rev3",
      id: "2",
    });
  });

  it.each([
    [{ kind: "acceptAll" as const }, { kind: "docx_accept_all_revisions" }],
    [{ kind: "rejectAll" as const }, { kind: "docx_reject_all_revisions" }],
    [
      {
        kind: "addComment" as const,
        paragraphId: "p2",
        start: 1,
        end: 3,
        text: "看看",
        author: "我",
      },
      {
        kind: "docx_add_comment",
        paragraph_id: "p2",
        start: 1,
        end: 3,
        text: "看看",
        author: "我",
      },
    ],
    [
      { kind: "reply" as const, parentId: "c1", text: "好", author: "我" },
      { kind: "docx_reply_comment", parent_id: "c1", text: "好", author: "我" },
    ],
    [
      { kind: "deleteComment" as const, commentId: "c1" },
      { kind: "docx_delete_comment", comment_id: "c1" },
    ],
  ])("sends exactly one op for %o", async (intent, op) => {
    const env = fakeEnv({ original: docWith([]), docs: {} });
    env.setNextDoc(1, docWith([]));
    await runDocxReviewIntent(intent, env.session, env.deps);
    expect(env.written).toEqual([[op]]);
  });
});

describe("revision targets", () => {
  it("copies identity and location, never run_ids", () => {
    expect(revisionTargetOf(REV_A)).toEqual({
      key: "rev1",
      revision_kind: "ins",
      author: "张三",
      date: "2026-11-01T08:00:00Z",
      id: "1",
      block_id: "p0",
      paragraph_id: "p0",
    });
    expect(
      revisionTargetOf({ key: "rev5", kind: "sectionFormat", id: "9", sectionIndex: 0 }),
    ).toEqual({
      key: "rev5",
      revision_kind: "sectionFormat",
      author: "",
      date: null,
      id: "9",
      section_index: 0,
    });
  });

  it("translates top-level keys back to positional ids with the base model; nested ids stay", () => {
    const base = { ...docWith([]), blockWireIds: { w00000001: "p0" } };
    const nested = { ...REV_A, blockId: "tbl0", paragraphId: "tbl0-r0c0-p0" };
    expect(
      revisionTargetOf({ ...REV_A, blockId: "w00000001", paragraphId: "w00000001" }, base),
    ).toMatchObject({ block_id: "p0", paragraph_id: "p0" });
    expect(revisionTargetOf(nested, base)).toMatchObject({
      block_id: "tbl0",
      paragraph_id: "tbl0-r0c0-p0",
    });
  });

  it("sends a new comment on a paraId-keyed paragraph with its positional id", async () => {
    const original = { ...docWith([]), blockWireIds: { w00000002: "p1" } };
    const env = fakeEnv({ original, docs: {} });
    env.setNextDoc(1, docWith([]));
    const intent = {
      kind: "addComment" as const,
      paragraphId: "w00000002",
      start: 0,
      end: 1,
      text: "x",
      author: "我",
    };
    await runDocxReviewIntent(intent, env.session, env.deps);
    expect(env.written[0]![0]).toMatchObject({ kind: "docx_add_comment", paragraph_id: "p1" });
  });

  it("matches by identity, preferring the same key among duplicates", () => {
    const dup = { ...REV_A, key: "rev7" };
    expect(findLatestRevision([dup, { ...REV_A }], REV_A)?.key).toBe("rev1");
    expect(findLatestRevision([dup], REV_A)?.key).toBe("rev7");
    expect(findLatestRevision([{ ...REV_A, author: "别人" }], REV_A)).toBeUndefined();
  });
});

describe("dataUrlSha256", () => {
  it("hashes the decoded bytes like the host content_hash", async () => {
    const bytes = Buffer.from("PK\u0003\u0004 docx bytes");
    const url = `data:application/vnd.openxmlformats;base64,${bytes.toString("base64")}`;
    expect(await dataUrlSha256(url)).toBe(createHash("sha256").update(bytes).digest("hex"));
  });
});
