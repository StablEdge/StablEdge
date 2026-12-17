import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ChatSidebar } from "./ChatSidebar";

const chatState = vi.hoisted(() => ({
  threads: [] as Array<{
    id: string;
    title: string;
    createdAt: number;
    updatedAt: number;
    workspaceUuid?: string | null;
  }>,
  activeThreadId: null as string | null,
  createThread: vi.fn(),
  switchThread: vi.fn(),
  deleteThread: vi.fn(),
  renameThread: vi.fn(),
  toggleThreadPin: vi.fn(),
  refreshThreadList: vi.fn(),
  streamingByThread: {} as Record<string, boolean>,
}));

const workspaceState = vi.hoisted(() => ({
  state: {
    workspaces: [
      {
        uuid: "ws-alpha",
        name: "Alpha 项目",
        kind: "local",
        is_pinned: false,
        ssh_profile_id: null,
        availability: "available",
      },
    ],
  },
  integrityReport: null as null | {
    orphanThreads: Array<{ id: string; workspaceUuid: string }>;
  },
  load: vi.fn(),
  loadIntegrityReport: vi.fn(),
  previewReconcile: vi.fn(),
  confirmReconcile: vi.fn(),
  registerProject: vi.fn(),
  registerRemoteProject: vi.fn(),
  createCompositeProject: vi.fn(),
  compositeMembers: {} as Record<string, unknown>,
  loadCompositeMembers: vi.fn(),
  updateCompositeMembers: vi.fn(),
  detectNestedGit: vi.fn(),
  convertToComposite: vi.fn(),
  renameProject: vi.fn(),
  setProjectPinned: vi.fn(),
  deleteProject: vi.fn(),
}));

vi.mock("../../../stores/chatStore", () => ({
  useChatStore: (selector: (state: typeof chatState) => unknown) => selector(chatState),
}));

vi.mock("../../../stores/workspaceStore", () => ({
  useWorkspaceStore: (selector?: (state: typeof workspaceState) => unknown) =>
    selector ? selector(workspaceState) : workspaceState,
}));

vi.mock("../../../stores/sshConnectionStore", () => ({
  useSshConnectionStore: (
    selector: (state: { statusByProfile: Record<string, string>; init: () => void }) => unknown,
  ) => selector({ statusByProfile: {}, init: vi.fn() }),
}));

vi.mock("../../../features/remote-control/remoteTurnStore", () => ({
  useRemoteTurnStore: (selector: (state: { busyThreads: Record<string, boolean> }) => unknown) =>
    selector({ busyThreads: {} }),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const map: Record<string, string> = {
        "sidebar.globalDrawer": "全局",
        "sidebar.newProject": "新建项目",
        "sidebar.pendingRecovery": "待恢复对话",
        "sidebar.projectStateUnavailable": "项目状态待加载",
        "sidebar.reconcileTitle": "确认恢复项目绑定",
        "sidebar.reconcileConfirm": "恢复项目绑定",
        "sidebar.reconcileApply": "确认恢复",
      };
      return map[key] ?? key;
    },
  }),
}));

vi.mock("./NewProjectModal", () => ({
  NewProjectModal: ({
    onConfirmLocal,
  }: {
    onConfirmLocal: (path: string, name: string) => void;
  }) => <button onClick={() => onConfirmLocal("C:/demo", "Demo")}>确认本地</button>,
}));

vi.mock("../projectFiles/ConfirmModal", () => ({
  ConfirmModal: ({
    title,
    confirmLabel,
    onConfirm,
  }: {
    title: string;
    confirmLabel: string;
    onConfirm: () => void;
  }) => (
    <div>
      <span>{title}</span>
      <button onClick={onConfirm}>{confirmLabel}</button>
    </div>
  ),
}));

vi.mock("./WorkspaceDrawer", () => ({
  WorkspaceDrawer: ({
    title,
    expanded,
    threads,
  }: {
    title: string;
    expanded: boolean;
    threads: Array<{ id: string; title: string }>;
  }) => (
    <div data-testid={`drawer-${title}`} data-expanded={expanded ? "true" : "false"}>
      {expanded
        ? threads.map((thread) => (
            <div key={thread.id} data-testid={`thread-${thread.id}`}>
              {thread.title}
            </div>
          ))
        : null}
    </div>
  ),
}));

function makeThread(
  id: string,
  title: string,
  workspaceUuid: string | null = null,
): (typeof chatState.threads)[number] {
  return {
    id,
    title,
    createdAt: 1,
    updatedAt: 1,
    workspaceUuid,
  };
}

const SCOPE_TOKEN = {
  authTenantId: "tenant",
  principalKey: "principal",
  storageTenantKey: "storage-tenant",
  storageUserKey: "storage-user",
  generation: 1,
};

describe("ChatSidebar", () => {
  beforeEach(() => {
    chatState.threads = [];
    chatState.activeThreadId = null;
    workspaceState.load.mockClear();
    workspaceState.integrityReport = null;
    workspaceState.previewReconcile.mockReset();
    workspaceState.confirmReconcile.mockReset();
    workspaceState.confirmReconcile.mockResolvedValue({
      workspaceUuid: "new-workspace",
      reboundThreadIds: [],
      updatedOutputCount: 0,
      threadCountBefore: 0,
      threadCountAfter: 0,
    });
    chatState.refreshThreadList.mockReset();
  });

  afterEach(() => {
    chatState.threads = [];
    chatState.activeThreadId = null;
  });

  it("聚焦项目对话时展开对应项目目录，而不是默认撑开全局", () => {
    chatState.threads = [
      makeThread("t-global", "全局对话"),
      makeThread("t-alpha", "项目对话", "ws-alpha"),
    ];
    chatState.activeThreadId = "t-alpha";

    render(<ChatSidebar />);

    expect(screen.getByTestId("drawer-Alpha 项目")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("drawer-全局")).toHaveAttribute("data-expanded", "false");
    expect(screen.getByTestId("thread-t-alpha")).toBeTruthy();
    expect(screen.queryByTestId("thread-t-global")).toBeNull();
  });

  it("聚焦全局对话时才展开全局抽屉", () => {
    chatState.threads = [
      makeThread("t-global", "全局对话"),
      makeThread("t-alpha", "项目对话", "ws-alpha"),
    ];
    chatState.activeThreadId = "t-global";

    render(<ChatSidebar />);

    expect(screen.getByTestId("drawer-全局")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("drawer-Alpha 项目")).toHaveAttribute("data-expanded", "false");
    expect(screen.getByTestId("thread-t-global")).toBeTruthy();
    expect(screen.queryByTestId("thread-t-alpha")).toBeNull();
  });

  it("从全局对话切到项目对话时展开该项目", () => {
    chatState.threads = [
      makeThread("t-global", "全局对话"),
      makeThread("t-alpha", "项目对话", "ws-alpha"),
    ];
    chatState.activeThreadId = "t-global";
    const { rerender } = render(<ChatSidebar />);
    expect(screen.getByTestId("drawer-全局")).toHaveAttribute("data-expanded", "true");

    chatState.activeThreadId = "t-alpha";
    rerender(<ChatSidebar />);

    expect(screen.getByTestId("drawer-Alpha 项目")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("thread-t-alpha")).toBeTruthy();
  });

  it("孤儿项目对话显示在待恢复分组，且聚焦时自动展开", () => {
    chatState.threads = [
      makeThread("t-global", "全局对话"),
      makeThread("t-orphan", "仍可恢复的对话", "missing-workspace"),
    ];
    workspaceState.integrityReport = {
      orphanThreads: [{ id: "t-orphan", workspaceUuid: "missing-workspace" }],
    };
    chatState.activeThreadId = "t-orphan";

    render(<ChatSidebar />);

    expect(screen.getByTestId("drawer-待恢复对话")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("thread-t-orphan")).toBeTruthy();
    expect(screen.queryByTestId("thread-t-global")).toBeNull();
  });

  it("完整性报告返回前不把未知项目对话误判为待恢复", () => {
    chatState.threads = [makeThread("t-project", "项目对话", "not-loaded-yet")];
    chatState.activeThreadId = "t-project";

    render(<ChatSidebar />);

    expect(screen.queryByTestId("drawer-待恢复对话")).toBeNull();
    expect(screen.getByTestId("drawer-项目状态待加载")).toHaveAttribute("data-expanded", "true");
    expect(screen.getByTestId("thread-t-project")).toBeTruthy();
  });

  it("滚动区内顺序：CI/CD → 全局 → 分割线 → 新建项目 → 项目", () => {
    render(<ChatSidebar />);
    const order = Array.from(screen.getByTestId("chat-sidebar-scroll").children).map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(order).toEqual([
      "drawer-cicd.conversations.drawer",
      "drawer-全局",
      "chat-sidebar-divider",
      "sidebar-new-project",
      expect.stringMatching(/./),
    ]);
    expect(screen.getByTestId("chat-sidebar-scroll")).toContainElement(
      screen.getByTestId("drawer-Alpha 项目"),
    );
  });

  it("登记新目录时直接应用 dry-run 方案", async () => {
    const plan = {
      action: "register",
      canonicalPath: "C:/demo",
      requestedName: "Demo",
      existingNames: [],
      markerUuid: null,
      proposedUuid: "new-workspace",
      sourceUuid: null,
      boundThreadCount: 0,
      orphanThreadCount: 0,
      requiresConfirmation: false,
      conflictUuids: [],
    } as const;
    const scopedPlan = { plan, scopeToken: SCOPE_TOKEN };
    workspaceState.previewReconcile.mockResolvedValue(scopedPlan);

    render(<ChatSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    fireEvent.click(screen.getByRole("button", { name: "确认本地" }));

    await waitFor(() =>
      expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(scopedPlan, false),
    );
    expect(chatState.refreshThreadList).toHaveBeenCalledOnce();
  });

  it("重绑定需要用户在对话框中明确确认", async () => {
    const plan = {
      action: "rebind",
      canonicalPath: "C:/demo",
      requestedName: "Demo",
      existingNames: ["Old Demo"],
      markerUuid: "marker-workspace",
      proposedUuid: "marker-workspace",
      sourceUuid: "old-workspace",
      boundThreadCount: 2,
      orphanThreadCount: 3,
      requiresConfirmation: true,
      conflictUuids: [],
    } as const;
    const scopedPlan = { plan, scopeToken: SCOPE_TOKEN };
    workspaceState.previewReconcile.mockResolvedValue(scopedPlan);

    render(<ChatSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    fireEvent.click(screen.getByRole("button", { name: "确认本地" }));

    expect(await screen.findByText("确认恢复项目绑定")).toBeTruthy();
    expect(workspaceState.confirmReconcile).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认恢复" }));
    await waitFor(() =>
      expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(scopedPlan, true, {
        restoreArchived: false,
      }),
    );
  });

  it("路径冲突时禁止应用方案", async () => {
    workspaceState.previewReconcile.mockResolvedValue({
      plan: {
        action: "conflict",
        canonicalPath: "C:/demo",
        requestedName: "Demo",
        existingNames: ["Demo A", "Demo B"],
        markerUuid: null,
        proposedUuid: "",
        sourceUuid: null,
        boundThreadCount: 0,
        orphanThreadCount: 0,
        requiresConfirmation: true,
        conflictUuids: ["ws-a", "ws-b"],
      },
      scopeToken: SCOPE_TOKEN,
    });

    render(<ChatSidebar />);
    fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    fireEvent.click(screen.getByRole("button", { name: "确认本地" }));

    await waitFor(() => expect(workspaceState.previewReconcile).toHaveBeenCalledOnce());
    expect(workspaceState.confirmReconcile).not.toHaveBeenCalled();
  });
});
