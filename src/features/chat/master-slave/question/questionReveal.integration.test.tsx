// @vitest-environment jsdom
/**
 * 问题卡跳转（↩ 出处 / 已回传）→ 分页历史对话里定位到旧段落之后继续流式输出：
 * 请求落地即消费、落点底色闪现限时摘掉、最新段挂载且贴底不被重复锁住
 * （复现问题卡跳转后最后一个回答段一直挂着 active + 高亮、对话被锁定）。
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useChatStore } from "../../../../stores/chatStore";
import { FIND_ACTIVE_ATTR, FIND_SEGMENT_ATTR } from "../../../conversation-find/constants";
import { JUMP_HIGHLIGHT_ATTR, JUMP_HIGHLIGHT_MS } from "../../../jump-highlight/constants";
import { useConversationFindStore } from "../../../conversation-find/conversationFindStore";
import {
  PAGED_BOTTOM_TOP,
  PAGED_HISTORY,
  PAGED_STREAMED,
  PAGED_THREAD,
  append,
  container,
  elapse,
  frames,
  installScrollGeometry,
  lockSpy,
  mounted,
  rootContaining,
  scrollIntoView,
  scrollToBottom,
  seedPagedThread,
  segment,
  segmentId,
  streamed,
} from "../../../conversation-find/__tests__/pagedRevealFixture";
import { PagedHarness } from "../../../conversation-find/__tests__/pagedRevealHarness";
import { QuestionCard } from "./QuestionCard";
import { revealInThread } from "./questionReveal";
import { makeQuestion } from "./questionTestFixtures";
import { QUESTION_STATUS } from "./constants";

vi.mock("../../../../stores/uiPreferencesStore", () => {
  const state = { values: {} as Record<string, string>, loaded: false };
  const useUiPreferences = (selector?: (s: Record<string, unknown>) => unknown) =>
    selector ? selector(state) : state;
  useUiPreferences.subscribe = () => () => {};
  useUiPreferences.getState = () => state;
  return { useUiPreferences };
});
vi.mock("../../../../components/editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
vi.mock("../../../../stores/editorStore", () => ({
  useEditorStore: Object.assign(() => undefined, { getState: () => ({}) }),
}));
const openPeerThread = vi.hoisted(() => vi.fn());
vi.mock(import("../../../peer-inbox/peerMessages"), async (importOriginal) => ({
  ...(await importOriginal()),
  openPeerThread,
}));

/** ↩ 出处指向的早期回答段（在渲染页下界之前）。 */
const SOURCE_SEQ = 21;
/** 最后一轮：用户段（回答回传送达处）与其后的助手回答段。 */
const LAST_USER_SEQ = PAGED_HISTORY - 2;
const LAST_ANSWER_SEQ = PAGED_HISTORY - 1;
const NEWEST_SEQ = PAGED_HISTORY + PAGED_STREAMED - 1;
/** 等 revealInThread 里串行的 await 全部落地所需的微任务轮数。 */
const MICROTASK_ROUNDS = 5;

const loadMessagesAround = vi.fn((_threadId: string, _seqNo: number) => Promise.resolve());

async function flushMicrotasks() {
  for (let index = 0; index < MICROTASK_ROUNDS; index += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function request() {
  return useConversationFindStore.getState().revealByThread[PAGED_THREAD];
}

function highlightNodes(): Element[] {
  return Array.from(document.querySelectorAll(`[${JUMP_HIGHLIGHT_ATTR}]`));
}

/** 流式追加之后：最新回答段已挂载、没有闪现高亮和当前标记，贴底照常、没被再次锁住。 */
function expectNewestFollowsStream() {
  expect(mounted(NEWEST_SEQ)).toBe(true);
  const newest = rootContaining(NEWEST_SEQ, FIND_SEGMENT_ATTR);
  expect(newest).toBeDefined();
  expect(newest?.hasAttribute(JUMP_HIGHLIGHT_ATTR)).toBe(false);
  expect(newest?.hasAttribute(FIND_ACTIVE_ATTR)).toBe(false);
  expect(highlightNodes()).toHaveLength(0);
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  expect(lockSpy).toHaveBeenCalledTimes(1);
  expect(container().scrollTop).toBe(PAGED_BOTTOM_TOP);
}

beforeAll(async () => {
  await initI18n("zh-CN");
  installScrollGeometry();
});

beforeEach(() => {
  vi.useFakeTimers();
  loadMessagesAround.mockClear();
  seedPagedThread({ loadMessagesAround: loadMessagesAround as never });
  // 切到该对话：真实实现最终也是调 switchThread。
  openPeerThread.mockReset();
  openPeerThread.mockImplementation(async (threadId: string) => {
    useChatStore.getState().switchThread(threadId);
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("question card reveal on a paged history thread", () => {
  it("consumes the request, drops the jump highlight and keeps following the stream", async () => {
    render(<PagedHarness active />);
    const source = segment(SOURCE_SEQ);
    let found = false;
    await act(async () => {
      found = await revealInThread({
        threadId: PAGED_THREAD,
        segmentId: source.id,
        turnId: source.turnId,
        seqNo: SOURCE_SEQ,
      });
    });
    expect(found).toBe(true);
    expect(openPeerThread).toHaveBeenCalledWith(PAGED_THREAD);
    expect(loadMessagesAround).toHaveBeenCalledWith(PAGED_THREAD, SOURCE_SEQ);
    frames();
    expect(mounted(SOURCE_SEQ)).toBe(true);
    expect(request()?.consumed).toBe(true);
    expect(rootContaining(SOURCE_SEQ, JUMP_HIGHLIGHT_ATTR)).toBeDefined();

    elapse(JUMP_HIGHLIGHT_MS);
    expect(highlightNodes()).toHaveLength(0);

    scrollToBottom();
    append(streamed(PAGED_HISTORY, PAGED_HISTORY + PAGED_STREAMED));
    frames();
    elapse(JUMP_HIGHLIGHT_MS);
    expectNewestFollowsStream();
  });

  it("jumping from 已回传 to the same round's user segment does not pin the newest answer", async () => {
    const question = makeQuestion({
      status: QUESTION_STATUS.DELIVERED,
      answer_text: "先备份",
      answer_to_thread_id: PAGED_THREAD,
      delivered_segment_id: segmentId(LAST_USER_SEQ),
    });
    render(
      <>
        <QuestionCard question={question} />
        <PagedHarness active />
      </>,
    );
    fireEvent.click(screen.getByTestId("question-delivered-link"));
    await flushMicrotasks();
    expect(openPeerThread).toHaveBeenCalledWith(PAGED_THREAD);
    expect(request()?.segmentId).toBe(segmentId(LAST_USER_SEQ));
    frames();
    expect(request()?.consumed).toBe(true);
    expect(mounted(LAST_ANSWER_SEQ)).toBe(true);

    // 同一轮继续流式输出：新段并进最后一轮的回答块。
    scrollToBottom();
    append(streamed(PAGED_HISTORY, PAGED_HISTORY + PAGED_STREAMED));
    frames();
    elapse(JUMP_HIGHLIGHT_MS);
    expectNewestFollowsStream();
  });
});
