import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => "scope-token",
}));
type HostHandler = (event: { payload: { domain: string; revision: number } }) => void;
const host = vi.hoisted(() => ({ handler: null as HostHandler | null }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(async (_name: string, handler: HostHandler) => {
    host.handler = handler;
    return () => undefined;
  }),
}));

import { CommandError } from "../../platform/invoke";
import { NOTIFICATION_OP_DISMISS, NOTIFICATION_OP_READ } from "./constants";
import { subscribeNotificationUpdates, useNotificationStore } from "./notificationStore";

function entry(id: string, read = false) {
  return {
    id,
    kind: "k",
    category: "info",
    title: `t-${id}`,
    body: "",
    source: null,
    created_at: null,
    updated_at: null,
    expires_at: null,
    state: "pending",
    read_at: read ? "2025-01-01T00:00:00Z" : null,
    dismissed_at: null,
    revision: 1,
    deleted: false,
    payload: null,
  };
}

function snapshot(items: ReturnType<typeof entry>[], revision = 1) {
  return {
    available: true,
    revision,
    unread_count: items.filter((i) => i.read_at === null).length,
    pending_action_count: 0,
    items,
  };
}

const initial = useNotificationStore.getState();

beforeEach(() => {
  invokeCmd.mockReset();
  useNotificationStore.setState(initial, true);
});

describe("notificationStore", () => {
  it("loads the host snapshot into list and badge count", async () => {
    invokeCmd.mockResolvedValue(snapshot([entry("a"), entry("b", true)], 4));
    await useNotificationStore.getState().refresh();
    const s = useNotificationStore.getState();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.NOTIFICATIONS_LIST);
    expect(s.items.map((i) => i.id)).toEqual(["a", "b"]);
    expect(s.unreadCount).toBe(1);
    expect(s.revision).toBe(4);
    expect(s.available).toBe(true);
  });

  it("marks read and dismisses through the host push command", async () => {
    invokeCmd.mockResolvedValueOnce(snapshot([entry("a", true)], 5));
    expect(await useNotificationStore.getState().markRead(["a"])).toBe(true);
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.NOTIFICATIONS_MARK, {
      ids: ["a"],
      op: NOTIFICATION_OP_READ,
      scopeToken: "scope-token",
    });
    expect(useNotificationStore.getState().unreadCount).toBe(0);

    invokeCmd.mockResolvedValueOnce(snapshot([], 6));
    expect(await useNotificationStore.getState().dismiss(["a"])).toBe(true);
    expect(invokeCmd).toHaveBeenLastCalledWith(CMD.NOTIFICATIONS_MARK, {
      ids: ["a"],
      op: NOTIFICATION_OP_DISMISS,
      scopeToken: "scope-token",
    });
    expect(useNotificationStore.getState().items).toEqual([]);
  });

  it("silent mark read leaves busy and the error bar alone (F14 read on open)", async () => {
    invokeCmd.mockRejectedValueOnce(
      new CommandError({ code: "SYNC_UB_UNAVAILABLE", message: "down", retryable: true }),
    );
    const pending = useNotificationStore.getState().markRead(["a"], { silent: true });
    expect(useNotificationStore.getState().busy).toBe(false);
    expect(await pending).toBe(false);
    expect(useNotificationStore.getState().lastErrorCode).toBeNull();
    expect(useNotificationStore.getState().busy).toBe(false);
  });

  it("skips empty mark requests", async () => {
    expect(await useNotificationStore.getState().markRead([""])).toBe(true);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("keeps existing data when the network fails", async () => {
    invokeCmd.mockResolvedValueOnce(snapshot([entry("a")], 2));
    await useNotificationStore.getState().refresh();
    invokeCmd.mockRejectedValue(
      new CommandError({ code: "SYNC_UB_UNAVAILABLE", message: "down", retryable: true }),
    );
    await useNotificationStore.getState().refresh();
    expect(await useNotificationStore.getState().dismiss(["a"])).toBe(false);
    const s = useNotificationStore.getState();
    expect(s.items.map((i) => i.id)).toEqual(["a"]);
    expect(s.unreadCount).toBe(1);
    expect(s.lastErrorCode).toBe("SYNC_UB_UNAVAILABLE");
    expect(s.busy).toBe(false);
  });

  it("reset clears everything and drops results of calls started before it", async () => {
    invokeCmd.mockResolvedValueOnce(snapshot([entry("a")], 3));
    await useNotificationStore.getState().refresh();
    useNotificationStore.getState().openPanel();
    let resolveStale: (value: unknown) => void = () => undefined;
    invokeCmd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    const stale = useNotificationStore.getState().refresh();
    useNotificationStore.getState().reset();
    resolveStale(snapshot([entry("old")], 8));
    await stale;
    const s = useNotificationStore.getState();
    expect(s.items).toEqual([]);
    expect(s.revision).toBe(0);
    expect(s.unreadCount).toBe(0);
    expect(s.available).toBe(false);
    expect(s.panelOpen).toBe(false);
  });

  it("overwrites an aggregated entry in place by id (received → replied → unread again)", async () => {
    // 按会话聚合的通知：同一个 id 先后是「收到」「有回复」两种 kind（具体取值与这里无关）。
    const AGG_KIND = { RECEIVED: "agg.received", REPLIED: "agg.replied" } as const;
    const received = { ...entry("agg"), kind: AGG_KIND.RECEIVED, revision: 1 };
    invokeCmd.mockResolvedValueOnce(snapshot([received, entry("other")], 1));
    await useNotificationStore.getState().refresh();
    invokeCmd.mockResolvedValueOnce(snapshot([{ ...received, read_at: "x" }, entry("other")], 2));
    await useNotificationStore.getState().markRead(["agg"]);
    expect(useNotificationStore.getState().items.find((i) => i.id === "agg")?.read_at).toBe("x");
    const replied = {
      ...received,
      kind: AGG_KIND.REPLIED,
      title: "新回复",
      revision: 3,
    };
    invokeCmd.mockResolvedValueOnce(snapshot([replied, entry("other")], 3));
    await useNotificationStore.getState().refresh();
    const s = useNotificationStore.getState();
    expect(s.items.map((i) => i.id)).toEqual(["agg", "other"]);
    expect(s.items[0]).toMatchObject({
      kind: AGG_KIND.REPLIED,
      revision: 3,
      read_at: null,
    });
    expect(s.unreadCount).toBe(2);
  });

  it("refreshes when the host reports a newer notifications revision", async () => {
    await subscribeNotificationUpdates();
    invokeCmd.mockResolvedValue(snapshot([entry("n")], 9));
    host.handler?.({ payload: { domain: "skill_catalog", revision: 99 } });
    expect(invokeCmd).not.toHaveBeenCalled();
    host.handler?.({ payload: { domain: "notifications", revision: 9 } });
    await vi.waitFor(() => expect(useNotificationStore.getState().revision).toBe(9));
    expect(useNotificationStore.getState().items.map((i) => i.id)).toEqual(["n"]);
  });

  it("ignores host updates while deactivation is pending and resumes after reset", async () => {
    await subscribeNotificationUpdates();
    invokeCmd.mockResolvedValue(snapshot([entry("old")], 5));
    useNotificationStore.getState().suspendUpdates();
    host.handler?.({ payload: { domain: "notifications", revision: 5 } });
    expect(invokeCmd).not.toHaveBeenCalled();
    useNotificationStore.getState().reset();
    invokeCmd.mockResolvedValue(snapshot([entry("new")], 2));
    host.handler?.({ payload: { domain: "notifications", revision: 2 } });
    await vi.waitFor(() => expect(useNotificationStore.getState().revision).toBe(2));
    expect(useNotificationStore.getState().items.map((i) => i.id)).toEqual(["new"]);
  });

  it("strips inline html from display fields but leaves ids and links alone", async () => {
    const rich = {
      ...entry("<b>id</b>"),
      title: "<b>张三</b> 申请加入 &amp; 审批",
      body: "第一行<br>第二行 a < b",
      source: { type: "share", id: "s<b>1</b>", deeplink: "app://x?a=1&amp;b=<b>" },
      actions: [{ id: "approve", label: "<b>同意</b>", style: null, requires_reason: false }],
    };
    invokeCmd.mockResolvedValueOnce({ ...snapshot([], 1), unread_count: 1, items: [rich] });
    await useNotificationStore.getState().refresh();
    const [item] = useNotificationStore.getState().items;
    expect(item.title).toBe("张三 申请加入 & 审批");
    expect(item.title).not.toMatch(/<\/?b>/);
    expect(item.body).toBe("第一行\n第二行 a < b");
    expect(item.actions[0].label).toBe("同意");
    expect(item.id).toBe("<b>id</b>");
    expect(item.source).toEqual(rich.source);
  });

  it("drops a refresh that was in flight when deactivation started", async () => {
    let resolveStale: (value: unknown) => void = () => undefined;
    invokeCmd.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    const stale = useNotificationStore.getState().refresh();
    useNotificationStore.getState().suspendUpdates();
    resolveStale(snapshot([entry("old")], 8));
    await stale;
    expect(useNotificationStore.getState().revision).toBe(0);
    expect(useNotificationStore.getState().items).toEqual([]);
  });
});
