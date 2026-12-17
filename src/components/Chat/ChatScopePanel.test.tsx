import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const safetyApi = vi.hoisted(() => ({
  setThreadSafety: vi.fn(),
  setGlobalSafety: vi.fn(),
  getThreadSafetySnapshot: vi.fn(),
  importThreadSafety: vi.fn(),
}));
vi.mock("../../api/threadSafety", () => safetyApi);
const api = vi.hoisted(() => ({
  setThreadAccessScope: vi.fn(),
  getThreadAccessScopeSnapshot: vi.fn(),
  inheritThreadAccessScope: vi.fn(),
}));
vi.mock("../../api/threadAccessScope", () => api);
const reminders = vi.hoisted(() => ({ upsert: vi.fn() }));
vi.mock("../../features/system-reminders", () => ({
  useSystemReminderStore: { getState: () => reminders },
}));

import { useConfigStore, type AccessScope } from "../../stores/configStore";
import { useThreadAccessScopeStore } from "../../stores/threadAccessScopeStore";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import { ChatSafetySelector } from "./ChatSafetySelector";

const updateScope = vi.fn();

function openPanel() {
  fireEvent.click(screen.getByTestId("chat-safety-selector"));
  return within(screen.getByTestId("chat-scope-panel"));
}

const setGlobal = (accessScope: AccessScope) =>
  act(() => {
    useConfigStore.setState({
      config: { ...useConfigStore.getState().config, accessScope },
    } as never);
  });

const mirror = (patch: Partial<ReturnType<typeof useThreadAccessScopeStore.getState>>) =>
  act(() => {
    useThreadAccessScopeStore.setState({ loaded: true, ...patch });
  });

beforeEach(() => {
  useThreadSafetyStore.getState().reset();
  useThreadSafetyStore.setState({ loaded: true });
  useThreadAccessScopeStore.getState().reset();
  for (const fn of [...Object.values(api), ...Object.values(safetyApi)]) fn.mockReset();
  reminders.upsert.mockReset();
  updateScope.mockReset().mockResolvedValue(undefined);
  useConfigStore.setState({ config: { accessScope: "restricted" }, updateScope } as never);
  mirror({});
});

describe("ChatScopePanel", () => {
  it("没有单独设置时按全局选中并标出默认项；两块面板并排，各有小标题", () => {
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    const [restricted, full] = panel.getAllByRole("option");
    expect(restricted).toHaveAttribute("aria-selected", "true");
    expect(restricted).toHaveTextContent("picker.safety.default");
    expect(full).toHaveAttribute("aria-selected", "false");
    expect(full).not.toHaveTextContent("picker.safety.default");
    expect(panel.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(panel.queryByTestId("chat-scope-note")).toBeNull();

    const popover = screen.getByTestId("chat-safety-popover");
    expect(within(popover).getAllByRole("listbox")).toHaveLength(2);
    expect(screen.getByTestId("chat-safety-panel")).toHaveTextContent("picker.safety.label");
    expect(screen.getByTestId("chat-scope-panel")).toHaveTextContent("picker.scope.label");
  });

  it("选项调 thread_access_scope_set，不做乐观更新；成功后收起，事件到了才变", async () => {
    api.setThreadAccessScope.mockResolvedValue({ scope: "full", source: "thread", revision: 1 });
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    fireEvent.click(panel.getAllByRole("option")[1]);
    expect(api.setThreadAccessScope).toHaveBeenCalledWith("thread-1", "full");
    // 镜像没有收到事件前，选中项不变
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.queryByTestId("chat-scope-panel")).toBeNull());
    expect(screen.getByTestId("chat-scope-indicator")).toHaveAttribute("data-scope", "restricted");

    mirror({ revision: 1, entries: { "thread-1": "full" } });
    expect(screen.getByTestId("chat-scope-indicator")).toHaveAttribute("data-scope", "full");
  });

  it("写入失败时提示，镜像不变、面板不收起", async () => {
    api.setThreadAccessScope.mockRejectedValue({ code: "THREAD_ACCESS_SCOPE_STORAGE_FAILED" });
    render(<ChatSafetySelector threadId="thread-1" />);

    fireEvent.click(openPanel().getAllByRole("option")[1]);
    await waitFor(() => expect(reminders.upsert).toHaveBeenCalled());
    expect(useThreadAccessScopeStore.getState().entries).toEqual({});
    expect(screen.getByTestId("chat-scope-panel")).toBeInTheDocument();
  });

  it("选带「默认」的那项：照样交给宿主（宿主据此删掉单独设置），回到跟随全局", async () => {
    mirror({ entries: { "thread-1": "full" } });
    api.setThreadAccessScope.mockResolvedValue({
      scope: "restricted",
      source: "global",
      revision: 2,
    });
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    const [restricted, full] = panel.getAllByRole("option");
    expect(full).toHaveAttribute("aria-selected", "true");
    expect(panel.getByTestId("chat-scope-note")).toHaveTextContent("safetySelector.explicitNote");
    fireEvent.click(restricted);
    expect(api.setThreadAccessScope).toHaveBeenCalledWith("thread-1", "restricted");
    await waitFor(() => expect(screen.queryByTestId("chat-scope-panel")).toBeNull());
  });

  it("新对话还没有 id 时只记在内存的草稿上，不调命令；选回默认项即清掉", async () => {
    render(<ChatSafetySelector threadId={null} />);

    fireEvent.click(openPanel().getAllByRole("option")[1]);
    expect(api.setThreadAccessScope).not.toHaveBeenCalled();
    expect(useThreadAccessScopeStore.getState().draftScope).toBe("full");
    expect(screen.getByTestId("chat-scope-indicator")).toHaveAttribute("data-scope", "full");
    await waitFor(() => expect(screen.queryByTestId("chat-scope-panel")).toBeNull());

    fireEvent.click(openPanel().getAllByRole("option")[0]);
    expect(useThreadAccessScopeStore.getState().draftScope).toBeNull();
    expect(api.setThreadAccessScope).not.toHaveBeenCalled();
  });

  it("底部开关改的是全局配置（与设置页同一个写入口），面板不收起", async () => {
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    const toggle = panel.getByRole("switch");
    fireEvent.click(toggle);
    expect(updateScope).toHaveBeenCalledWith("full");
    expect(api.setThreadAccessScope).not.toHaveBeenCalled();
    await waitFor(() => expect(toggle).not.toBeDisabled());

    setGlobal("full");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    // 「默认」标签移到另一项，没有单独设置的对话跟着变
    const [restricted, full] = panel.getAllByRole("option");
    expect(full).toHaveTextContent("picker.safety.default");
    expect(full).toHaveAttribute("aria-selected", "true");
    expect(restricted).not.toHaveTextContent("picker.safety.default");
    expect(screen.getByTestId("chat-scope-panel")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(updateScope).toHaveBeenLastCalledWith("restricted");
  });

  it("全局写入失败：开关保持原值并提示", async () => {
    updateScope.mockRejectedValue(new Error("save failed"));
    render(<ChatSafetySelector threadId="thread-1" />);

    const toggle = openPanel().getByRole("switch");
    fireEvent.click(toggle);
    await waitFor(() => expect(reminders.upsert).toHaveBeenCalled());
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  it("有单独设置时全局变化不改选中项，并显示单独设置附注", () => {
    mirror({ entries: { "thread-1": "restricted" } });
    setGlobal("full");
    render(<ChatSafetySelector threadId="thread-1" />);

    const panel = openPanel();
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    expect(panel.getByTestId("chat-scope-note")).toBeInTheDocument();
    setGlobal("restricted");
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    // 单独设的值与全局相同也照样保留，直到手动选回默认项
    expect(panel.getByTestId("chat-scope-note")).toBeInTheDocument();
  });

  it("用户配置还没读到时按受限显示，不报错；读到全局模式后跟着变", () => {
    act(() => {
      useConfigStore.setState({ config: null });
    });
    render(<ChatSafetySelector threadId="thread-1" />);

    expect(screen.getByTestId("chat-scope-indicator")).toHaveAttribute("data-scope", "restricted");
    const panel = openPanel();
    expect(panel.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    expect(panel.getByRole("switch")).toHaveAttribute("aria-checked", "false");

    setGlobal("full");
    expect(screen.getByTestId("chat-scope-indicator")).toHaveAttribute("data-scope", "full");
    expect(panel.getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
  });

  it("按钮上的小图标：受限模式是一把锁、固定用次要字色，全局模式是显示器、用警示色", () => {
    render(<ChatSafetySelector threadId="thread-1" />);
    const icon = () => screen.getByTestId("chat-scope-indicator");

    expect(icon()).toHaveAttribute("data-scope", "restricted");
    // 12px 下带锁文件夹看不清，按钮上只用锁；面板选项仍是带锁文件夹
    expect(icon()).toHaveClass("lucide-lock");
    expect(icon()).not.toHaveClass("lucide-folder-lock");
    expect(icon()).toHaveAttribute("width", "12");
    expect(icon()).not.toHaveClass("text-warning");
    // 自己带颜色，不继承按钮：安全确认关掉时按钮是警示色，受限的小图标不能跟着变
    expect(icon()).toHaveClass("text-fg-muted");
    // 访问范围不改按钮本身的颜色，那是安全确认的状态
    expect(screen.getByTestId("chat-safety-selector")).toHaveClass("text-fg-muted");

    setGlobal("full");
    expect(icon()).toHaveAttribute("data-scope", "full");
    expect(icon()).toHaveClass("lucide-monitor");
    expect(icon()).toHaveClass("text-warning");
    expect(icon()).not.toHaveClass("text-fg-muted");
    expect(screen.getByTestId("chat-safety-selector")).toHaveClass("text-fg-muted");

    const restricted = openPanel().getAllByRole("option")[0];
    const optionIcon = restricted.querySelector("svg.lucide-folder-lock");
    expect(optionIcon).toHaveAttribute("width", "14");
  });
});
