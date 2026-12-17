import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../platform/dialog", () => ({ pickDirectoryPath: vi.fn() }));

import type { Thread } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { shouldCollapseOnEscape } from "./islandEscape";
import {
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_THREADS,
  PREF_KEY_ISLAND_WORKSPACE,
} from "./islandPrefs";
import { IslandThreadSwitcher } from "./IslandThreadSwitcher";

const WS = "ws-island";
const now = Date.now();
const thread = (id: string, title: string, patch: Partial<Thread> = {}): Thread => ({
  id,
  title,
  createdAt: now,
  updatedAt: now,
  workspaceUuid: WS,
  ...patch,
});

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(undefined);
  useWorkspaceStore.setState({
    state: { mode: "local", active_workspace: null, workspaces: [{ uuid: WS, path: "D:/i" }] },
  } as never);
  useUiPreferences.setState({
    loaded: true,
    values: {
      [PREF_KEY_ISLAND_WORKSPACE]: WS,
      [PREF_KEY_ISLAND_THREAD]: "cur",
      [PREF_KEY_ISLAND_THREADS]: '["cur","bg","live"]',
    },
    set: (k, v) => useUiPreferences.setState((s) => ({ values: { ...s.values, [k]: v } })),
  });
  useChatStore.setState({
    threads: [
      thread("cur", "当前的对话", { msgCount: 1 }),
      thread("bg", "后台的对话", { msgCount: 1, updatedAt: now - 1 }),
      thread("live", "", { updatedAt: now - 2 }),
      thread("project", "项目原有的对话"),
    ],
    activeThreadId: "cur",
    segmentsByThread: {},
    streamingByThread: { live: { turnId: "t" } },
    completedUnreadThreadIds: ["bg"],
  } as never);
});

/** 胶囊挂在 window 上的 Esc 收起监听（与 IslandCapsule 同一判据）。 */
function watchCapsuleCollapse() {
  const collapse = vi.fn();
  const onKeyDown = (e: KeyboardEvent) => {
    if (shouldCollapseOnEscape(e)) collapse();
  };
  window.addEventListener("keydown", onKeyDown);
  return { collapse, stop: () => window.removeEventListener("keydown", onKeyDown) };
}

function openList() {
  fireEvent.click(screen.getByRole("button", { name: /当前的对话/ }));
  return screen.getByRole("menu");
}

describe("IslandThreadSwitcher", () => {
  it("shows the current title with an alert dot for unread background island threads", () => {
    render(<IslandThreadSwitcher threadId="cur" />);
    expect(screen.getByRole("button", { name: /当前的对话/ })).toBeInTheDocument();
    expect(screen.getByTestId("island-switcher-alert")).toBeInTheDocument();
  });

  it("lists only island threads with their status, plus a new-conversation entry", () => {
    render(<IslandThreadSwitcher threadId="cur" />);
    const list = openList();
    expect(within(list).getByText("新对话")).toBeInTheDocument();
    expect(within(list).getByText("后台的对话")).toBeInTheDocument();
    expect(within(list).queryByText("项目原有的对话")).toBeNull();
    expect(within(list).getByText("未读")).toBeInTheDocument();
    expect(within(list).getByText("回复中")).toBeInTheDocument();
    // 未命名的空对话显示「新对话 · 时间」，不是「岛对话」。
    expect(within(list).getByText(/^新对话 · \d{2}:\d{2}$/)).toBeInTheDocument();
  });

  it("switches the island thread when a row is clicked", () => {
    render(<IslandThreadSwitcher threadId="cur" />);
    fireEvent.click(within(openList()).getByText("后台的对话"));
    expect(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD]).toBe("bg");
    expect(useChatStore.getState().activeThreadId).toBe("bg");
  });

  it("Esc closes the list first and does not collapse the capsule", () => {
    const capsule = watchCapsuleCollapse();
    render(<IslandThreadSwitcher threadId="cur" />);
    openList();
    const trigger = screen.getByRole("button", { name: /当前的对话/ });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(capsule.collapse).not.toHaveBeenCalled();
    // 列表关掉之后再按 Esc，才轮到胶囊收起。
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(capsule.collapse).toHaveBeenCalledTimes(1);
    capsule.stop();
  });

  it("Esc on an open row menu closes the menu but keeps the list", () => {
    const capsule = watchCapsuleCollapse();
    render(<IslandThreadSwitcher threadId="cur" />);
    const row = within(openList()).getByText("后台的对话").closest("[data-thread-id]")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    const more = within(row as HTMLElement).getByRole("button", { name: "更多操作" });
    expect(more).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: /当前的对话/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(capsule.collapse).not.toHaveBeenCalled();
    capsule.stop();
  });

  it("offers only pin / rename / delete and renames inline (Enter commits, Esc cancels)", async () => {
    vi.useFakeTimers();
    render(<IslandThreadSwitcher threadId="cur" />);
    const row = within(openList()).getByText("后台的对话").closest("[data-thread-id]")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    const menu = screen.getAllByRole("menu").at(-1)!;
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(items).toEqual(["置顶对话", "重命名", "删除对话"]);

    fireEvent.click(within(menu).getByText("重命名"));
    await act(async () => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
    const input = screen.getByRole("textbox", { name: "重命名" });
    fireEvent.change(input, { target: { value: "不要了" } });
    const capsule = watchCapsuleCollapse();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(capsule.collapse).not.toHaveBeenCalled();
    capsule.stop();
    expect(useChatStore.getState().threads.find((t) => t.id === "bg")?.title).toBe("后台的对话");
    // 取消后列表仍开着，可以再从菜单进重命名并用 Enter 提交。
    expect(screen.getByRole("button", { name: /当前的对话/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const again = screen.getByText("后台的对话").closest("[data-thread-id]")!;
    fireEvent.contextMenu(again, { clientX: 10, clientY: 10 });
    vi.useFakeTimers();
    fireEvent.click(within(screen.getAllByRole("menu").at(-1)!).getByText("重命名"));
    await act(async () => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
    const input2 = screen.getByRole("textbox", { name: "重命名" });
    fireEvent.change(input2, { target: { value: "新名字" } });
    fireEvent.keyDown(input2, { key: "Enter" });
    expect(useChatStore.getState().threads.find((t) => t.id === "bg")?.title).toBe("新名字");
  });

  it("confirms before deleting and then moves to the next island thread", async () => {
    render(<IslandThreadSwitcher threadId="cur" />);
    const row = within(openList()).getByText("当前的对话").closest("[data-thread-id]")!;
    fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
    vi.useFakeTimers();
    fireEvent.click(within(screen.getAllByRole("menu").at(-1)!).getByText("删除对话"));
    await act(async () => {
      vi.runAllTimers();
    });
    vi.useRealTimers();
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/当前的对话/)).toBeInTheDocument();
    expect(invokeCmd).not.toHaveBeenCalledWith("thread_delete", expect.anything());
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await vi.waitFor(() =>
      expect(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD]).toBe("bg"),
    );
    expect(invokeCmd).toHaveBeenCalledWith("thread_delete", expect.objectContaining({ id: "cur" }));
  });
});
