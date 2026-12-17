import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";

const state = {
  threads: [{ id: "t1" }],
  segmentsByThread: {} as Record<string, ChatSegment[]>,
  renderPagesByThread: {},
  streamingByThread: {} as Record<string, unknown>,
  modeTransitioningByThread: {},
  statusTextByThread: {},
  errorNoticeByThread: {} as Record<string, unknown>,
  fileOutputsByThread: {} as Record<string, unknown[]>,
  modeByThread: {},
  ensureThreadHydrated: vi.fn(async () => undefined),
  abandonHarness: vi.fn(async () => undefined),
  sendMessage: vi.fn((options: { onUserSegmentSaved?: () => void }) => {
    options.onUserSegmentSaved?.();
  }),
};
const rows = [1, 3, 2].map((n) => ({
  id: `o${n}`,
  thread_id: "t1",
  file_name: `f${n}.pdf`,
  stored_path: `/secret/f${n}.pdf`,
  file_size: n * 10,
  mime_type: "application/pdf",
  title: `文件${n}`,
  source: "generated",
  created_at: 1000 + n,
}));

vi.mock("../../stores/chatStore", () => ({ useChatStore: { getState: () => state } }));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: { getState: () => ({ models: [], effortByModel: {} }) },
  resolveThreadModelKey: () => "default-model",
  resolveThreadThinking: () => false,
  resolveModelEffort: () => null,
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
vi.mock("../chat/sidebarFolders/sidebarFolderStore", () => ({
  useSidebarFolderStore: {
    getState: () => ({
      folderIdByThread: {},
      foldersByWorkspace: {},
      loaded: true,
      ensureLoaded: async () => {},
    }),
    subscribe: () => () => {},
  },
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => rows) }));

const { handleMore } = await import("./bridgeRoutes");
const { summaryOf } = await import("./bridgeView");
const flush = (pending: Promise<unknown>) => pending as never;
const call = (type: string, body: Record<string, unknown>) => handleMore(type, body, flush, "dev1");

beforeEach(() => {
  state.segmentsByThread = {};
  state.streamingByThread = {};
  state.errorNoticeByThread = {};
  state.fileOutputsByThread = {};
  state.sendMessage.mockClear();
});

describe("artifact.list", () => {
  it("pages newest first without local paths", async () => {
    const first = await call("artifact.list", { conversation_id: "t1", limit: 2 });
    expect(first).toMatchObject({ ok: true, body: { next_cursor: "2" } });
    const items = (first as unknown as { body: { items: Record<string, unknown>[] } }).body.items;
    expect(items.map((item) => item.id)).toEqual(["o3", "o2"]);
    expect(items[0]).toEqual({
      id: "o3",
      conversation_id: "t1",
      name: "f3.pdf",
      title: "文件3",
      mime: "application/pdf",
      size: 30,
      source: "generated",
      created_at: 1003,
    });
    const rest = await call("artifact.list", { conversation_id: "t1", cursor: "2" });
    expect(rest).toEqual({ ok: true, body: { items: [expect.objectContaining({ id: "o1" })] } });
    expect(await call("artifact.list", { conversation_id: "nope" })).toMatchObject({
      code: "not_found",
    });
  });

  it("puts a count in the summary once outputs are loaded", () => {
    expect(summaryOf({ id: "t1" } as never)).not.toHaveProperty("artifacts");
    state.fileOutputsByThread.t1 = [{ created_at: 5 }, { created_at: 9 }];
    expect(summaryOf({ id: "t1" } as never)).toMatchObject({
      artifacts: { count: 2, latest_at: 9 },
    });
  });
});

describe("conversation.resume", () => {
  it("sends 继续 for an interrupted plain turn and refuses when nothing is pending", async () => {
    expect(await call("conversation.resume", { conversation_id: "t1" })).toMatchObject({
      code: "rejected",
    });
    state.errorNoticeByThread.t1 = { decision: { canRetry: true } };
    expect(summaryOf({ id: "t1" } as never)).toMatchObject({ resumable: { kind: "agent" } });
    expect(await call("conversation.resume", { conversation_id: "t1" })).toEqual({
      ok: true,
      body: { conversation_id: "t1" },
    });
    expect(state.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: "继续", threadId: "t1" }),
    );
    state.streamingByThread.t1 = { turnId: "x" };
    expect(await call("conversation.resume", { conversation_id: "t1" })).toMatchObject({
      code: "busy",
    });
  });

  it("resumes a model failure with resume:true and the failed model", async () => {
    state.segmentsByThread.t1 = [
      { id: "s", turnId: "c", seqNo: 1, segType: "summary", content: "摘要" },
      {
        id: "f",
        turnId: "a",
        seqNo: 2,
        segType: "recoverable_model_failure",
        content: "",
        metadata: { modelKey: "m1" },
      },
    ] as ChatSegment[];
    expect(await call("conversation.resume", { conversation_id: "t1" })).toMatchObject({
      ok: true,
    });
    expect(state.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ content: "", resume: true, modelKey: "m1" }),
    );
    expect(await call("conversation.abandon", { conversation_id: "t1" })).toMatchObject({
      code: "rejected",
    });
  });
});
