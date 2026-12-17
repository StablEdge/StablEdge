import { describe, expect, it } from "vitest";
import type { ChatState } from "../../../../stores/chatState";
import {
  NON_JSON_MARKER,
  conversationExportFileName,
  parsePersistedSegments,
  serializeConversationExport,
  snapshotStore,
  type ConversationExport,
} from "./conversationExport";

function chatState(partial: Partial<ChatState>): ChatState {
  return {
    activeThreadId: null,
    streamingByThread: {},
    segmentsByThread: {},
    renderPagesByThread: {},
    hydratedRevisionByThread: {},
    messageLoadStatusByThread: {},
    contextUsageByThread: {},
    ...partial,
  } as ChatState;
}

describe("conversationExport", () => {
  it("解析持久层段数组；解析失败时保留原文", () => {
    expect(parsePersistedSegments('[{"seqNo":1}]')).toEqual({
      segments: [{ seqNo: 1 }],
      raw: null,
      parseError: null,
    });
    const broken = parsePersistedSegments("{oops");
    expect(broken.segments).toBeNull();
    expect(broken.raw).toBe("{oops");
    expect(broken.parseError).toBeTruthy();
    expect(parsePersistedSegments('{"a":1}').parseError).toBe("not an array");
  });

  it("内存快照只取目标对话的条目，未加载时为 null", () => {
    const state = chatState({
      activeThreadId: "t1",
      segmentsByThread: { t1: [], t2: [] } as unknown as ChatState["segmentsByThread"],
      hydratedRevisionByThread: { t1: 3 },
      messageLoadStatusByThread: { t1: "loaded" },
    });
    expect(snapshotStore(state, "t1")).toMatchObject({
      isActiveThread: true,
      isStreaming: false,
      segments: [],
      hydratedRevision: 3,
      messageLoadStatus: "loaded",
    });
    expect(snapshotStore(state, "t3")).toMatchObject({
      isActiveThread: false,
      segments: null,
      hydratedRevision: null,
      messageLoadStatus: null,
    });
  });

  it("序列化时显式标记 undefined / NaN / Infinity，而不是丢弃或写成 null", () => {
    const payload = {
      store: { segments: [{ seqNo: Number.NaN, a: undefined, b: Infinity, c: -Infinity }] },
    } as unknown as ConversationExport;
    const parsed = JSON.parse(serializeConversationExport(payload)) as {
      store: { segments: Array<Record<string, unknown>> };
    };
    expect(parsed.store.segments[0]).toEqual({
      seqNo: NON_JSON_MARKER.nan,
      a: NON_JSON_MARKER.undefined,
      b: NON_JSON_MARKER.infinity,
      c: NON_JSON_MARKER.negativeInfinity,
    });
  });

  it("文件名带安全化的对话 id 与本地时间戳", () => {
    const now = new Date(2026, 0, 2, 3, 4, 5);
    expect(conversationExportFileName("abc/def:1", now)).toBe(
      "stabledge-conversation-abc_def_1-20260102-030405.json",
    );
  });
});
