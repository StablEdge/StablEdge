import { describe, expect, it } from "vitest";
import {
  EMPTY_THREAD_KEEP,
  emptyThreadKeepReason,
  type EmptyThreadFacts,
} from "./emptyThreadDiscard";

const DELETABLE: EmptyThreadFacts = {
  plainThread: true,
  messageCount: 0,
  messagesKnown: true,
  inForkRelation: false,
  pinned: false,
  openInOtherPane: false,
  openInOtherWindow: false,
  hasDraft: false,
  running: false,
  hasBackgroundWork: false,
  bound: false,
  remote: false,
  hasWorktree: false,
};

describe("emptyThreadKeepReason 空对话关闭即删判定", () => {
  it("全部条件满足时可以删", () => {
    expect(emptyThreadKeepReason(DELETABLE)).toBeNull();
  });

  const negations: Array<[string, Partial<EmptyThreadFacts>, string]> = [
    ["有消息", { messageCount: 1 }, EMPTY_THREAD_KEEP.HAS_MESSAGES],
    ["消息未知", { messagesKnown: false }, EMPTY_THREAD_KEEP.MESSAGES_UNKNOWN],
    ["分叉关系", { inForkRelation: true }, EMPTY_THREAD_KEEP.FORK],
    ["置顶", { pinned: true }, EMPTY_THREAD_KEEP.PINNED],
    ["其它栏开着", { openInOtherPane: true }, EMPTY_THREAD_KEEP.OPEN_ELSEWHERE],
    ["其它窗口开着", { openInOtherWindow: true }, EMPTY_THREAD_KEEP.OPEN_ELSEWHERE],
    ["有草稿", { hasDraft: true }, EMPTY_THREAD_KEEP.DRAFT],
    ["在途流", { running: true }, EMPTY_THREAD_KEEP.RUNNING],
    ["后台活", { hasBackgroundWork: true }, EMPTY_THREAD_KEEP.BACKGROUND],
    ["绑定", { bound: true }, EMPTY_THREAD_KEEP.BOUND],
    ["远端渠道", { remote: true }, EMPTY_THREAD_KEEP.REMOTE],
    ["工作树", { hasWorktree: true }, EMPTY_THREAD_KEEP.WORKTREE],
    ["非普通对话", { plainThread: false }, EMPTY_THREAD_KEEP.NOT_PLAIN],
  ];

  it.each(negations)("%s 时保留", (_name, patch, reason) => {
    expect(emptyThreadKeepReason({ ...DELETABLE, ...patch })).toBe(reason);
  });
});
