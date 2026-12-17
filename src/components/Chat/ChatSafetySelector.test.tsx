import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const api = vi.hoisted(() => ({
  setThreadSafety: vi.fn(),
  setGlobalSafety: vi.fn(),
  getThreadSafetySnapshot: vi.fn(),
  importThreadSafety: vi.fn(),
}));
vi.mock("../../api/threadSafety", () => api);
// 同一个按钮下的右块「文件访问范围」另有 ChatScopePanel.test.tsx；这里只挡住它拉快照。
vi.mock("../../api/threadAccessScope", () => ({
  setThreadAccessScope: vi.fn(),
  getThreadAccessScopeSnapshot: vi.fn(async () => ({ revision: 0, entries: [] })),
  inheritThreadAccessScope: vi.fn(),
}));
const reminders = vi.hoisted(() => ({ upsert: vi.fn() }));
vi.mock("../../features/system-reminders", () => ({
  useSystemReminderStore: { getState: () => reminders },
}));

import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { ChatSafetySelector } from "./ChatSafetySelector";

function openPanel() {
  fireEvent.click(screen.getByTestId("chat-safety-selector"));
  return within(screen.getByTestId("chat-safety-panel"));
}

const mirror = (patch: Partial<ReturnType<typeof useThreadSafetyStore.getState>>) =>
  act(() => {
    useThreadSafetyStore.setState({ loaded: true, ...patch });
  });

beforeEach(() => {
  useThreadSafetyStore.getState().reset();
  for (const fn of Object.values(api)) fn.mockReset();
  reminders.upsert.mockReset();
});

describe("ChatSafetySelector", () => {
  it("没有显式档时按全局选中，并标出默认项；底部是全局开关", () => {
    mirror({ globalLevel: "auto_allow" });
    render(<ChatSafetySelector threadId="thread-1" />);

    expect(screen.getByTestId("chat-safety-selector")).toHaveClass("text-warning");
    const panel = openPanel();
    const [on, off] = panel.getAllByRole("option");
    expect(off).toHaveAttribute("aria-selected", "true");
    expect(on).toHaveAttribute("aria-selected", "false");
    expect(off).toHaveTextContent("picker.safety.default");
    expect(panel.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(panel.queryByTestId("chat-safety-note")).toBeNull();
  });

  it("选档调 thread_safety_set，不做乐观更新；成功后收起", async () => {
    mirror({ globalLevel: "confirm" });
    api.setThreadSafety.mockResolvedValue({ level: "auto_allow" });
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    fireEvent.click(panel.getAllByRole("option")[1]);
    expect(api.setThreadSafety).toHaveBeenCalledWith("thread-1", "auto_allow");
    // 镜像没有收到事件前，选中项不变
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.queryByTestId("chat-safety-panel")).toBeNull());
  });

  it("写入失败时提示，镜像不变、菜单不收起", async () => {
    mirror({ globalLevel: "confirm" });
    api.setThreadSafety.mockRejectedValue({ code: "THREAD_SAFETY_STORAGE_FAILED" });
    render(<ChatSafetySelector threadId="thread-1" />);

    fireEvent.click(openPanel().getAllByRole("option")[1]);
    await waitFor(() => expect(reminders.upsert).toHaveBeenCalled());
    expect(useThreadSafetyStore.getState().entries).toEqual({});
    expect(screen.getByTestId("chat-safety-panel")).toBeInTheDocument();
  });

  it("新对话还没有 id 时只记在内存的草稿上，不调命令", () => {
    mirror({ globalLevel: "confirm" });
    render(<ChatSafetySelector threadId={null} />);

    fireEvent.click(openPanel().getAllByRole("option")[1]);
    expect(api.setThreadSafety).not.toHaveBeenCalled();
    expect(useThreadSafetyStore.getState().draftLevel).toBe("auto_allow");
  });

  it("全局开关调 thread_safety_global_set，值随事件变化，菜单不收起", async () => {
    mirror({ globalLevel: "confirm" });
    api.setGlobalSafety.mockResolvedValue({ level: "auto_allow" });
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    const toggle = panel.getByRole("switch");
    fireEvent.click(toggle);
    expect(api.setGlobalSafety).toHaveBeenCalledWith(false);
    await waitFor(() => expect(toggle).not.toBeDisabled());
    expect(toggle).toHaveAttribute("aria-checked", "true");
    mirror({ globalLevel: "auto_allow", revision: 2 });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    // 「默认」标签移到另一档
    expect(panel.getAllByRole("option")[1]).toHaveTextContent("picker.safety.default");
    expect(screen.getByTestId("chat-safety-panel")).toBeInTheDocument();
  });

  it("全局写入失败：开关保持原值并提示", async () => {
    mirror({ globalLevel: "confirm" });
    api.setGlobalSafety.mockRejectedValue({ code: "THREAD_SAFETY_GLOBAL_WRITE_FAILED" });
    render(<ChatSafetySelector threadId="thread-1" />);

    const toggle = openPanel().getByRole("switch");
    fireEvent.click(toggle);
    await waitFor(() => expect(reminders.upsert).toHaveBeenCalled());
    expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  it("有显式档时全局变化不改选中项，并显示单独设置附注；手机放宽显示放宽附注", () => {
    mirror({
      globalLevel: "confirm",
      entries: {
        "thread-1": { level: "confirm", source: "desktop", expires_at: null, device_name: null },
        "thread-2": {
          level: "auto_allow",
          source: "mobile",
          expires_at: Date.now() + 30 * 60_000,
          device_name: "iPhone",
        },
      },
    });
    const { unmount } = render(<ChatSafetySelector threadId="thread-1" />);
    let panel = openPanel();
    mirror({ globalLevel: "auto_allow" });
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    expect(panel.getByTestId("chat-safety-note")).toHaveTextContent("safetySelector.explicitNote");
    unmount();

    render(<ChatSafetySelector threadId="thread-2" />);
    panel = openPanel();
    expect(panel.getByTestId("chat-safety-note")).toHaveTextContent(
      "safetySelector.phoneRelaxNote",
    );
  });
});
