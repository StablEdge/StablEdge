// @vitest-environment jsdom
/** Q-286-11 最近草稿环：存储上限 / 去重 / 跟随草稿删除与挪键，丢字量算与发送记号。 */
import { beforeEach, describe, expect, it } from "vitest";
import { forgetComposerDraft, moveComposerDraft } from "./composerDraftStorage";
import {
  COMPOSER_DRAFT_MAX_CHARS,
  COMPOSER_DRAFT_MAX_ENTRIES,
  DRAFT_HISTORY_PER_THREAD,
  DRAFT_LOSS_SIGNAL_TTL_MS,
} from "./constants";
import { listDraftVersions, pushDraftVersion } from "./draftHistoryStorage";
import {
  markComposerSubmitted,
  measureDraftLoss,
  recentDraftsFor,
  registerRecentDrafts,
  takeSubmitted,
} from "./draftLoss";

describe("draftHistoryStorage", () => {
  beforeEach(() => localStorage.clear());

  it("新的在前，每对话只留上限几版，与最新一版相同的不重复存", () => {
    for (let i = 0; i < DRAFT_HISTORY_PER_THREAD + 2; i += 1) {
      pushDraftVersion("t1", { text: `v${i}`, savedAt: i });
    }
    const newest = DRAFT_HISTORY_PER_THREAD + 1;
    pushDraftVersion("t1", { text: `v${newest}`, savedAt: 99 });
    const versions = listDraftVersions("t1");
    expect(versions).toHaveLength(DRAFT_HISTORY_PER_THREAD);
    expect(versions[0]).toEqual({ text: `v${newest}`, savedAt: newest });
    expect(versions.at(-1)?.text).toBe("v2");
  });

  it("空白和超长的不存", () => {
    pushDraftVersion("t1", { text: "  \n", savedAt: 1 });
    pushDraftVersion("t1", { text: "x".repeat(COMPOSER_DRAFT_MAX_CHARS + 1), savedAt: 2 });
    expect(listDraftVersions("t1")).toEqual([]);
  });

  it("对话数超出上限时淘汰最新一版也最老的对话", () => {
    for (let i = 0; i <= COMPOSER_DRAFT_MAX_ENTRIES; i += 1) {
      pushDraftVersion(`t${i}`, { text: "draft", savedAt: 100 + i });
    }
    expect(listDraftVersions("t0")).toEqual([]);
    expect(listDraftVersions(`t${COMPOSER_DRAFT_MAX_ENTRIES}`)).toHaveLength(1);
  });

  it("跟着草稿：删对话一起删，挪键一起挪并按时间合并", () => {
    pushDraftVersion("new", { text: "from-new", savedAt: 20 });
    pushDraftVersion("t1", { text: "old-t1", savedAt: 10 });
    moveComposerDraft("new", "t1");
    expect(listDraftVersions("new")).toEqual([]);
    expect(listDraftVersions("t1").map((v) => v.text)).toEqual(["from-new", "old-t1"]);
    forgetComposerDraft("t1");
    expect(listDraftVersions("t1")).toEqual([]);
  });
});

describe("measureDraftLoss", () => {
  it("按字符数被拿掉的部分，区分替换和删除", () => {
    expect(measureDraftLoss("前缀ABC后缀", "前缀X后缀")).toEqual({ removed: 3, inserted: true });
    expect(measureDraftLoss("前缀ABC后缀", "前缀后缀")).toEqual({ removed: 3, inserted: false });
    expect(measureDraftLoss("😀😀", "")).toEqual({ removed: 2, inserted: false });
    expect(measureDraftLoss("abc", "abcd")).toEqual({ removed: 0, inserted: true });
  });
});

describe("发送记号与最近草稿登记", () => {
  it("发送记号只用一次，过期不算", () => {
    const el = document.createElement("div");
    markComposerSubmitted(el);
    expect(takeSubmitted(el)).toBe(true);
    expect(takeSubmitted(el)).toBe(false);
    markComposerSubmitted(el);
    expect(takeSubmitted(el, Date.now() + DRAFT_LOSS_SIGNAL_TTL_MS + 1)).toBe(false);
  });

  it("只有登记过的编辑区查得到，注销后查不到", () => {
    const el = document.createElement("div");
    expect(recentDraftsFor(el)).toBeNull();
    const unregister = registerRecentDrafts(el, () => ({ versions: [], restore: () => undefined }));
    expect(recentDraftsFor(el)?.versions).toEqual([]);
    unregister();
    expect(recentDraftsFor(el)).toBeNull();
  });
});
