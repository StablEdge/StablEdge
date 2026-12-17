/** 待确定项（`d:`）的离线推送；一轮结束、审批、提问卡的推送在 bridgeNotify.test.ts。 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const chat = vi.hoisted(() => ({ state: {} as Record<string, any> }));
const needs = vi.hoisted(() => ({
  byThread: {} as Record<string, Array<{ id: string; kind: string }>>,
}));
const segments = vi.hoisted(() => ({ byThread: {} as Record<string, unknown[]> }));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../api/mobile", () => ({
  getMobilePushKeyStatus: vi.fn(),
  notifyMobile: vi.fn(),
}));
vi.mock("../../i18n/t", () => ({
  tKb: (key: string) => key.split(".").pop(),
  tNs: (_ns: string, key: string, options?: { name?: string }) =>
    options?.name === undefined ? key : `${key}|${options.name}`,
}));
vi.mock("../desktop-notification/turnSummaryText", () => ({
  turnSummaryText: (key: string) => key,
}));
vi.mock("./bridgeView", () => ({
  segmentsOf: (threadId: string) => segments.byThread[threadId] ?? [],
}));
vi.mock("./snapshot", () => ({
  NEED_DECISION: "d:",
  needsOf: (thread: { id: string }) => needs.byThread[thread.id] ?? [],
}));
const pending = vi.hoisted(() => ({
  state: { loaded: false, items: [] as Array<Record<string, any>> },
}));
vi.mock("../issues/questions/pendingQuestionsStore", () => ({
  usePendingQuestionsStore: { getState: () => pending.state },
}));

function pendingItem(id: string, sourceKind = "agent", masterTitle = "主对话", card?: string) {
  return {
    question: {
      id,
      status: "pending",
      source_kind: sourceKind,
      card_kind: card ?? null,
      master_thread_id: "m1",
    },
    master_title: masterTitle,
  };
}

import { collectNotices, resetNotifyForTest } from "./bridgeNotify";

beforeEach(() => {
  resetNotifyForTest();
  needs.byThread = {};
  segments.byThread = {};
  pending.state = { loaded: false, items: [] };
  chat.state = {
    threads: [
      { id: "t1", title: "部署" },
      { id: "t2", title: "" },
    ],
    streamingByThread: { t1: true },
    errorNoticeByThread: {},
  };
});

describe("collectNotices: pending decisions", () => {
  it("pushes new pending decisions as questions after the table first loads", () => {
    // 表没读到时不建基线；第一次读到的已有问题只当基线。
    collectNotices();
    pending.state = { loaded: true, items: [pendingItem("old")] };
    expect(collectNotices()).toEqual([]);

    pending.state.items = [
      pendingItem("old"),
      pendingItem("new"),
      pendingItem("mirror", "agent_card"),
      pendingItem("blank", "agent", ""),
    ];
    expect(collectNotices()).toEqual([
      {
        conversationId: "m1",
        title: "question",
        body: "主对话",
        kind: "question",
        needId: "d:new",
      },
      {
        conversationId: "m1",
        title: "question",
        body: "untitled",
        kind: "question",
        needId: "d:blank",
      },
    ]);
    expect(collectNotices()).toEqual([]);
  });

  it("does not push read-only card mirrors", () => {
    pending.state = { loaded: true, items: [] };
    collectNotices();
    pending.state.items = [
      pendingItem("confirm", "agent_confirm", "主对话", "confirm"),
      pendingItem("login", "agent_card", "主对话", "login_state"),
      pendingItem("legacy", "agent_confirm"),
    ];
    expect(collectNotices()).toEqual([]);
  });

  it("rebuilds the decision baseline when the table unloads", () => {
    pending.state = { loaded: true, items: [] };
    collectNotices();
    pending.state = { loaded: false, items: [] };
    collectNotices();
    pending.state = { loaded: true, items: [pendingItem("x")] };
    expect(collectNotices()).toEqual([]);
  });
});
