/**
 * AppLayout keep-alive 契约：切换一级页后 ChatWorkspaceShell 仍保持挂载
 * （DOM 存在但 hidden），切回时不重建子树。
 *
 * Bug 背景：此前一级导航是条件渲染，切走「对话」会真卸载流式中的
 * XMarkdown 子树导致 teardown 抛错整窗白屏；本测试锁住"常驻挂载 + hidden
 * 切换"的修复语义。子页面与侧栏均 stub 成占位，只测 AppLayout 自身的
 * 挂载 / 隐藏编排，不进入子组件行为。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { SidebarTab } from "./layoutPrefs";
import {
  PREF_KEY_ACTIVE_PAGE,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_SIDEBAR_OPEN,
} from "./layoutPrefs";
import { EVENT } from "../../platform/events";

const hostListeners = vi.hoisted(
  () => new Map<string, (event: { payload: Record<string, unknown> }) => void>(),
);
const editorActions = vi.hoisted(() => ({
  restoreSession: vi.fn().mockResolvedValue(undefined),
  restoreSplitLayout: vi.fn().mockResolvedValue(undefined),
  openBrowserTab: vi.fn(),
  closeTab: vi.fn(),
  openFile: vi.fn(),
  tabs: [] as unknown[],
}));
const suspendBrowserViews = vi.hoisted(() => vi.fn());
const chatPaneLayout = vi.hoisted(() => ({ expandedSidebarDockMinWidth: 0 }));

vi.mock("../../features/chat-workspace", () => ({
  ChatWorkspaceShell: () => <div data-testid="chat-shell">chat-shell</div>,
  WorkspaceLayoutPresetControls: () => <div data-testid="layout-presets" />,
  useChatPaneLayout: () => chatPaneLayout,
}));
vi.mock("./MainNavSidebarRegion", () => ({
  MainNavSidebarRegion: ({ setActiveTab }: { setActiveTab: (tab: SidebarTab) => void }) => (
    <nav>
      <button onClick={() => setActiveTab("chat")}>nav-chat</button>
      <button onClick={() => setActiveTab("settings")}>nav-settings</button>
    </nav>
  ),
}));
vi.mock("../chrome/CustomTitlebar", () => ({
  CustomTitlebar: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../KnowledgeBase/KBPanel", () => ({ KBPanel: () => <div>kb-stub</div> }));
vi.mock("../Skills/SkillStore", () => ({ AbilityCenter: () => <div>abilities-stub</div> }));
vi.mock("../../features/settings", () => ({
  SettingsPage: () => <div data-testid="settings-page">settings-stub</div>,
  DEFAULT_SETTINGS_TAB: "last",
}));
vi.mock("../../features/task/TaskPanel", () => ({ TaskPanel: () => <div>task-stub</div> }));
vi.mock("../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));
// 会话搜索弹窗常驻挂载并从 chatStore 读 `threads`，所以 stub 必须走 selector 而不是
// 无脑返回固定对象。
vi.mock("../../stores/chatStore", () => {
  const state = { loadConversations: vi.fn(), threads: [] };
  const useChatStore = (sel?: (s: Record<string, unknown>) => unknown) =>
    sel ? sel(state) : state;
  useChatStore.getState = () => state;
  useChatStore.subscribe = () => () => {};
  return { useChatStore };
});
vi.mock("../../stores/modelStore", () => ({
  useModelStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({ loadModels: vi.fn(), loadAssignments: vi.fn() }),
}));
vi.mock("../../stores/editorStore", () => {
  const useEditorStore = (sel?: (s: Record<string, unknown>) => unknown) =>
    sel ? sel(editorActions as unknown as Record<string, unknown>) : editorActions;
  useEditorStore.getState = () => editorActions;
  return { useEditorStore };
});
vi.mock("../../stores/browserHistoryStore", () => ({
  useBrowserHistoryStore: { getState: () => ({ load: vi.fn().mockResolvedValue(undefined) }) },
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: suspendBrowserViews,
}));

// 必须 hoist：`workspaceLayoutStore` 在模块加载期就调 `useUiPreferences.getState()`，
// 普通 const 那时还没初始化。
const prefValues = vi.hoisted(() => ({}) as Record<string, string>);
const setPref = vi.hoisted(() => vi.fn());
setPref.mockImplementation((key: string, value: string) => {
  prefValues[key] = value;
});
vi.mock("../../stores/uiPreferencesStore", () => {
  // 工厂被提升到文件顶部，`prefValues` / `setPref` 只能在调用时惰性取，不能在
  // 工厂体里直接解引用。
  const snapshot = () => ({ values: prefValues, set: setPref, loaded: true });
  const useUiPreferences = (sel: (s: Record<string, unknown>) => unknown) => sel(snapshot());
  useUiPreferences.getState = snapshot;
  // 其它 store 在模块加载期订阅偏好变化（如 workspaceLayoutStore 的 hydrate），
  // stub 必须提供 subscribe 才能走完 import。
  useUiPreferences.subscribe = () => () => {};
  return { useUiPreferences };
});

vi.mock("../../platform/invoke", () => ({
  invokeCommand: vi.fn().mockResolvedValue(false),
  // AppLayout 挂载会顺带触发 tap 画像登记等后台 IPC；缺这个导出会以未捕获拒绝的
  // 形式冒出来，虽不影响断言但会让 suite 报错。
  invokeCmd: vi.fn().mockResolvedValue(null),
  isErrorCode: () => false,
  // 通知面板经同事转发入口读取宿主环境；测试中按非 Tauri 运行时处理。
  isTauriRuntime: () => false,
}));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn(
    (name: string, handler: (event: { payload: Record<string, unknown> }) => void) => {
      hostListeners.set(name, handler);
      return Promise.resolve(vi.fn());
    },
  ),
  // AuthManager 在模块加载时就订阅 UI 事件（经 src/api/auth 的副作用单例），
  // 缺这个导出会让整个 suite 在 import 阶段失败。
  listenUiEvent: vi.fn(() => Promise.resolve(vi.fn())),
  listenHostEventInWindow: vi.fn(() => Promise.resolve(vi.fn())),
  listenPluginLifecycleEvent: vi.fn(() => Promise.resolve(vi.fn())),
  emitUiEvent: vi.fn(() => Promise.resolve()),
}));

import { AppLayout } from "./AppLayout";
import {
  requestAbilityInstall,
  useAbilityInstallRequestStore,
} from "../../stores/abilityInstallRequestStore";

describe("AppLayout 对话工作区 keep-alive", () => {
  beforeEach(() => {
    chatPaneLayout.expandedSidebarDockMinWidth = 0;
    delete prefValues[PREF_KEY_SIDEBAR_OPEN];
    setPref.mockClear();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
  });

  it("默认在 chat 页：工作区可见，无 hidden", () => {
    render(<AppLayout />);
    expect(screen.getByTestId("chat-shell")).toBeInTheDocument();
    expect(screen.getByTestId("chat-workspace-keepalive")).not.toHaveClass("hidden");
  });

  it("切到其它一级页：工作区仍挂载但 hidden，子页正常显示", async () => {
    render(<AppLayout />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "nav-settings" }));
    // 核心断言：ChatWorkspaceShell 没有被卸载（流式子树存活），仅被 hidden。
    expect(screen.getByTestId("chat-shell")).toBeInTheDocument();
    expect(screen.getByTestId("chat-workspace-keepalive")).toHaveClass("hidden");
    expect(screen.getByTestId("settings-page")).toBeInTheDocument();
    expect(suspendBrowserViews).toHaveBeenCalledWith(true);

    suspendBrowserViews.mockClear();
    await user.click(screen.getByRole("button", { name: "nav-chat" }));
    expect(screen.getByTestId("chat-workspace-keepalive")).not.toHaveClass("hidden");
    expect(screen.queryByTestId("settings-page")).not.toBeInTheDocument();
    expect(suspendBrowserViews).toHaveBeenCalledWith(false);
    expect(suspendBrowserViews).not.toHaveBeenCalledWith(true);
  });

  it("禁用 F5 默认刷新行为", () => {
    render(<AppLayout />);
    const prevented = !fireEvent.keyDown(window, { key: "F5", code: "F5", cancelable: true });
    expect(prevented).toBe(true);
  });

  it("窗口宽度不足时隐藏展开按钮，但保留宽屏下的展开偏好", () => {
    chatPaneLayout.expandedSidebarDockMinWidth = 1276;
    prefValues[PREF_KEY_SIDEBAR_OPEN] = "1";
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1150 });

    const { container } = render(<AppLayout />);

    expect(container.querySelector("[data-sidebar-toggle]")).toBeNull();
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_SIDEBAR_OPEN, "1");
    expect(setPref).not.toHaveBeenCalledWith(PREF_KEY_SIDEBAR_OPEN, "0");
  });

  it("响应 agent 浏览器 Host 事件：打开复用标签并关闭对应标签", () => {
    render(<AppLayout />);
    hostListeners.get(EVENT.HOST.BROWSER_TOOL_OPEN_REQUESTED)?.({
      payload: {
        thread_id: "thread-1",
        tab_id: "agent-thread-1",
        url: "https://example.com",
        activate: true,
      },
    });

    expect(setPref).toHaveBeenCalledWith(PREF_KEY_ACTIVE_PAGE, "chat");
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_EDITOR_PANEL_HIDDEN, "0");
    expect(editorActions.openBrowserTab).toHaveBeenCalledWith({
      url: "https://example.com",
      uuid: "agent-thread-1",
      activate: true,
      forceNew: true,
    });

    hostListeners.get(EVENT.HOST.BROWSER_TOOL_CLOSE_REQUESTED)?.({
      payload: { thread_id: "thread-1", tab_id: "agent-thread-1" },
    });
    expect(editorActions.closeTab).toHaveBeenCalledWith("browser:agent-thread-1");
  });

  it("产物卡片请求安装能力时切到能力页，且请求留给能力页自己取走", () => {
    render(<AppLayout />);

    act(() => requestAbilityInstall("C:/out/writer-studio.seplugin"));

    expect(screen.getByText("abilities-stub")).toBeInTheDocument();
    // 能力页此刻才挂载，切页不能顺手清请求，否则安装链路根本收不到文件。
    expect(useAbilityInstallRequestStore.getState().path).toBe("C:/out/writer-studio.seplugin");
    act(() => useAbilityInstallRequestStore.getState().clearRequest());
  });
});
