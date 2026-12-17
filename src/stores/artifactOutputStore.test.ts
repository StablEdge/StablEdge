import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOutputRecentPage, AgentOutputRow } from "../generated/commands";
import { installAccountScopeToken, resetAccountScopeForTest } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";
import { useArtifactOutputStore } from "./artifactOutputStore";
import { EMPTY_THREAD_VIEW } from "./artifactThreadView";

vi.mock("../platform/invoke", () => ({ invokeCmd: vi.fn() }));

function row(id: string, createdAt: number, threadId = "thread-1"): AgentOutputRow {
  return {
    id,
    idempotency_key: `stream:${id}`,
    workspace_uuid: null,
    thread_id: threadId,
    turn_id: "turn-1",
    stream_id: "stream-1",
    tool_call_id: id,
    file_name: `${id}.md`,
    stored_path: `C:/out/${id}.md`,
    file_size: 10,
    mime_type: "text/plain",
    title: id,
    description: "",
    source: "generated",
    primary: true,
    created_at: createdAt,
  };
}

/** 「全部」不传分组下界时宿主返回的计数形状。 */
const NO_COUNTS = { total: 0, group_counts: [] };

describe("artifactOutputStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAccountScopeForTest();
    useArtifactOutputStore.setState({
      panelOpen: false,
      panelFilter: "all",
      unseenIds: [],
      attentionTick: 0,
      reminders: { peek: true, badge: true },
      notifiedIds: [],
      items: [],
      nextCursor: null,
      loading: false,
      error: false,
      panelHolds: 0,
      panelDocked: false,
      threadView: EMPTY_THREAD_VIEW,
    });
  });

  it("queries the thread view directly with its own cursor, total and group counts", async () => {
    vi.mocked(invokeCmd)
      .mockResolvedValueOnce({
        items: [row("h2", 20, "thread-2"), row("h1", 10, "thread-2")],
        next_cursor: { created_at: 10, id: "h1" },
        total: 3,
        group_counts: [2, 1],
      })
      .mockResolvedValueOnce({
        items: [row("h0", 1, "thread-2")],
        next_cursor: null,
        total: 3,
        group_counts: [],
      });

    await useArtifactOutputStore.getState().loadThreadInitial("thread-2", [5]);
    await useArtifactOutputStore.getState().loadThreadMore();

    expect(invokeCmd).toHaveBeenNthCalledWith(1, "agent_output_list_recent", {
      cursor: null,
      limit: expect.any(Number),
      threadId: "thread-2",
      groupBoundaries: [5],
    });
    expect(invokeCmd).toHaveBeenNthCalledWith(2, "agent_output_list_recent", {
      cursor: { created_at: 10, id: "h1" },
      limit: expect.any(Number),
      threadId: "thread-2",
      groupBoundaries: null,
    });
    const view = useArtifactOutputStore.getState().threadView;
    expect(view.items.map((item) => item.id)).toEqual(["h2", "h1", "h0"]);
    expect(view).toMatchObject({ total: 3, groupCounts: [2, 1], nextCursor: null });
    // 「全部」的分页状态不受影响。
    expect(useArtifactOutputStore.getState().items).toEqual([]);
  });

  it("keeps thread view counts in step with recorded and removed artifacts", async () => {
    vi.mocked(invokeCmd).mockResolvedValueOnce({
      items: [row("h1", 10, "thread-2")],
      next_cursor: null,
      total: 1,
      group_counts: [0, 1],
    });
    await useArtifactOutputStore.getState().loadThreadInitial("thread-2", [50]);

    useArtifactOutputStore.getState().upsert(row("new", 60, "thread-2"));
    useArtifactOutputStore.getState().upsert(row("elsewhere", 70, "thread-3"));
    expect(useArtifactOutputStore.getState().threadView).toMatchObject({
      total: 2,
      groupCounts: [1, 1],
    });

    useArtifactOutputStore.getState().remove("h1");
    const view = useArtifactOutputStore.getState().threadView;
    expect(view.items.map((item) => item.id)).toEqual(["new"]);
    expect(view).toMatchObject({ total: 1, groupCounts: [1, 0] });
  });

  it("drops a thread page that resolves after switching to another thread", async () => {
    let resolveFirst!: (page: AgentOutputRecentPage) => void;
    vi.mocked(invokeCmd)
      .mockReturnValueOnce(
        new Promise<AgentOutputRecentPage>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({
        items: [row("b1", 1, "thread-b")],
        next_cursor: null,
        total: 1,
        group_counts: [],
      });

    const first = useArtifactOutputStore.getState().loadThreadInitial("thread-a", []);
    await useArtifactOutputStore.getState().loadThreadInitial("thread-b", []);
    resolveFirst({
      items: [row("a1", 2, "thread-a")],
      next_cursor: null,
      total: 1,
      group_counts: [],
    });
    await first;

    const view = useArtifactOutputStore.getState().threadView;
    expect(view.threadId).toBe("thread-b");
    expect(view.items.map((item) => item.id)).toEqual(["b1"]);
  });

  it("starts collapsed even when the pinned preference was saved", async () => {
    vi.resetModules();
    vi.doMock("./artifactOutputPrefs", async (importOriginal) => ({
      ...(await importOriginal<typeof import("./artifactOutputPrefs")>()),
      readArtifactPinned: () => true,
    }));
    try {
      const fresh = await import("./artifactOutputStore");
      expect(fresh.useArtifactOutputStore.getState().pinned).toBe(true);
      expect(fresh.useArtifactOutputStore.getState().panelOpen).toBe(false);
    } finally {
      vi.doUnmock("./artifactOutputPrefs");
    }
  });

  it("keeps a docked panel open on outside-close requests", () => {
    useArtifactOutputStore.getState().openPanel();
    useArtifactOutputStore.getState().setPanelDocked(true);
    useArtifactOutputStore.getState().requestClosePanel();
    expect(useArtifactOutputStore.getState().panelOpen).toBe(true);

    useArtifactOutputStore.getState().setPanelDocked(false);
    useArtifactOutputStore.getState().requestClosePanel();
    expect(useArtifactOutputStore.getState().panelOpen).toBe(false);
  });

  it("loads cursor pages and removes duplicate records", async () => {
    vi.mocked(invokeCmd)
      .mockResolvedValueOnce({
        items: [row("b", 2), row("a", 1)],
        next_cursor: { created_at: 1, id: "a" },
        ...NO_COUNTS,
      })
      .mockResolvedValueOnce({
        items: [row("a", 1), row("c", 0)],
        next_cursor: null,
        ...NO_COUNTS,
      });

    await useArtifactOutputStore.getState().loadInitial();
    await useArtifactOutputStore.getState().loadMore();

    expect(useArtifactOutputStore.getState().items.map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(useArtifactOutputStore.getState().nextCursor).toBeNull();
  });

  it("replaces stale records on an authoritative initial load", async () => {
    useArtifactOutputStore.setState({ items: [row("previous-account", 10)] });
    vi.mocked(invokeCmd).mockResolvedValueOnce({
      items: [row("current-account", 2)],
      next_cursor: null,
      ...NO_COUNTS,
    });

    await useArtifactOutputStore.getState().loadInitial();

    expect(useArtifactOutputStore.getState().items.map((item) => item.id)).toEqual([
      "current-account",
    ]);
  });

  it("drops an initial page returned after the account scope changed", async () => {
    let resolvePage!: (page: AgentOutputRecentPage) => void;
    vi.mocked(invokeCmd).mockReturnValueOnce(
      new Promise<AgentOutputRecentPage>((resolve) => {
        resolvePage = resolve;
      }),
    );
    installAccountScopeToken({
      authTenantId: "tenant",
      principalKey: "account-a",
      storageTenantKey: "tenant",
      storageUserKey: "account-a",
      generation: 1,
    });

    const pending = useArtifactOutputStore.getState().loadInitial();
    installAccountScopeToken({
      authTenantId: "tenant",
      principalKey: "account-b",
      storageTenantKey: "tenant",
      storageUserKey: "account-b",
      generation: 2,
    });
    useArtifactOutputStore.setState(useArtifactOutputStore.getInitialState(), true);
    resolvePage({ items: [row("account-a-output", 1)], next_cursor: null, ...NO_COUNTS });
    await pending;

    expect(useArtifactOutputStore.getState().items).toEqual([]);
    expect(useArtifactOutputStore.getState().loading).toBe(false);
  });

  it("treats an empty successful page as an empty list", async () => {
    useArtifactOutputStore.setState({ error: true });
    vi.mocked(invokeCmd).mockResolvedValueOnce({
      items: [],
      next_cursor: null,
      ...NO_COUNTS,
    });

    await useArtifactOutputStore.getState().loadInitial();

    expect(useArtifactOutputStore.getState()).toMatchObject({
      items: [],
      nextCursor: null,
      loading: false,
      error: false,
    });
  });

  it("clears a stale list error when a recorded artifact arrives", () => {
    useArtifactOutputStore.setState({ error: true });

    useArtifactOutputStore.getState().upsert(row("recorded", 2));

    expect(useArtifactOutputStore.getState().error).toBe(false);
  });

  it("upserts a recorded artifact at the correct position", () => {
    useArtifactOutputStore.setState({ items: [row("old", 1)] });
    useArtifactOutputStore.getState().upsert(row("new", 2));
    useArtifactOutputStore.getState().upsert(row("new", 2));

    expect(useArtifactOutputStore.getState().items.map((item) => item.id)).toEqual(["new", "old"]);
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["new"]);
  });

  it("deduplicates notifications and keeps artifacts unseen until each one is seen", () => {
    expect(useArtifactOutputStore.getState().upsert(row("a", 2))).toBe(true);
    expect(useArtifactOutputStore.getState().upsert(row("a", 2))).toBe(false);
    useArtifactOutputStore.getState().upsert(row("b", 3));
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["b", "a"]);

    // 展开大窗口不算看过：呼吸灯要等逐条悬停才熄灭。
    useArtifactOutputStore.getState().openPanel("thread");
    expect(useArtifactOutputStore.getState().panelFilter).toBe("thread");
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["b", "a"]);

    useArtifactOutputStore.getState().markSeen(["a"]);
    expect(useArtifactOutputStore.getState().unseenIds).toEqual(["b"]);
    useArtifactOutputStore.getState().remove("b");
    expect(useArtifactOutputStore.getState().unseenIds).toEqual([]);
  });

  it("only nudges the entry when both reminders are off and the panel is collapsed", () => {
    useArtifactOutputStore.getState().upsert(row("a", 1));
    expect(useArtifactOutputStore.getState().attentionTick).toBe(0);

    useArtifactOutputStore.getState().setReminders({ peek: false, badge: false });
    useArtifactOutputStore.getState().upsert(row("b", 2));
    expect(useArtifactOutputStore.getState().attentionTick).toBe(1);

    useArtifactOutputStore.getState().openPanel();
    useArtifactOutputStore.getState().upsert(row("c", 3));
    expect(useArtifactOutputStore.getState().attentionTick).toBe(1);
  });

  it("ignores outside-close requests while a card menu holds the panel", () => {
    useArtifactOutputStore.getState().openPanel();
    const release = useArtifactOutputStore.getState().holdPanel();

    useArtifactOutputStore.getState().requestClosePanel();
    expect(useArtifactOutputStore.getState().panelOpen).toBe(true);

    release();
    release();
    expect(useArtifactOutputStore.getState().panelHolds).toBe(0);
    useArtifactOutputStore.getState().requestClosePanel();
    expect(useArtifactOutputStore.getState().panelOpen).toBe(false);
  });
});
