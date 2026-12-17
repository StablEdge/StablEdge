import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { ChatProjectSelector } from "./ChatProjectSelector";

const chatState = vi.hoisted(() => ({
  threads: [] as Array<{ id: string; workspaceUuid: string | null; msgCount?: number }>,
  draftWorkspaceUuid: null as string | null,
  streamingByThread: {} as Record<string, boolean>,
  segmentsByThread: {} as Record<string, Array<{ role: string }>>,
  setThreadWorkspace: vi.fn(),
  refreshThreadList: vi.fn(),
}));
const workspaceState = vi.hoisted(() => ({
  state: {
    workspaces: [{ uuid: "ws-alpha", name: "Alpha", kind: "local" }],
  },
  previewReconcile: vi.fn(),
  confirmReconcile: vi.fn(),
  registerRemoteProject: vi.fn(),
  createCompositeProject: vi.fn(),
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: (selector: (state: typeof chatState) => unknown) => selector(chatState),
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (selector: (state: typeof workspaceState) => unknown) =>
    selector(workspaceState),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../Layout/workspaceSidebar/NewProjectModal", () => ({
  NewProjectModal: ({
    offerStartChat,
    existingProject,
    onConfirmLocal,
    onConfirmRemote,
    onOpenExistingProject,
    onCancel,
  }: {
    offerStartChat?: boolean;
    existingProject?: { uuid: string } | null;
    onConfirmLocal: (path: string, name: string, initGit: boolean, mode: string) => void;
    onConfirmRemote: (profileId: string, remotePath: string, name: string, mode: string) => void;
    onOpenExistingProject?: () => void;
    onCancel: () => void;
  }) => (
    <div data-testid="new-project-modal" data-offer-start-chat={String(offerStartChat)}>
      <button onClick={() => onConfirmRemote("profile", "/srv/app", "App", "create")}>
        confirm-remote
      </button>
      <button onClick={() => onConfirmLocal("C:/alpha", "Alpha", false, "create")}>
        confirm-local
      </button>
      {existingProject ? (
        <button onClick={onOpenExistingProject}>open-existing-{existingProject.uuid}</button>
      ) : null}
      <button onClick={onCancel}>cancel</button>
    </div>
  ),
}));

function openDropdown() {
  fireEvent.click(screen.getByTestId("chat-project-trigger"));
}

describe("ChatProjectSelector", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatState.threads = [];
    chatState.draftWorkspaceUuid = null;
    chatState.setThreadWorkspace.mockResolvedValue(true);
  });

  it("空对话的下拉里提供新建项目入口", () => {
    render(<ChatProjectSelector threadId={null} />);
    openDropdown();
    expect(screen.getByTestId("chat-project-create")).toHaveTextContent("sidebar.newProject");
  });

  it("新建成功后立即选中新项目", async () => {
    workspaceState.registerRemoteProject.mockResolvedValue({ uuid: "ws-new" });
    render(<ChatProjectSelector threadId={null} />);
    openDropdown();
    fireEvent.click(screen.getByTestId("chat-project-create"));
    fireEvent.click(screen.getByText("confirm-remote"));

    await waitFor(() => expect(chatState.setThreadWorkspace).toHaveBeenCalledWith(null, "ws-new"));
    await waitFor(() => expect(screen.queryByTestId("new-project-modal")).toBeNull());
  });

  it("尚未发消息的已建对话也能新建并绑定到该对话", async () => {
    chatState.threads = [{ id: "t-1", workspaceUuid: null, msgCount: 0 }];
    workspaceState.registerRemoteProject.mockResolvedValue({ uuid: "ws-new" });
    render(<ChatProjectSelector threadId="t-1" />);
    openDropdown();
    fireEvent.click(screen.getByTestId("chat-project-create"));
    fireEvent.click(screen.getByText("confirm-remote"));

    await waitFor(() => expect(chatState.setThreadWorkspace).toHaveBeenCalledWith("t-1", "ws-new"));
  });

  it("取消新建不改变当前项目", () => {
    render(<ChatProjectSelector threadId={null} />);
    openDropdown();
    fireEvent.click(screen.getByTestId("chat-project-create"));
    fireEvent.click(screen.getByText("cancel"));

    expect(screen.queryByTestId("new-project-modal")).toBeNull();
    expect(chatState.setThreadWorkspace).not.toHaveBeenCalled();
  });

  it("输入框里新建项目不提供「创建并开始对话」", () => {
    render(<ChatProjectSelector threadId={null} />);
    openDropdown();
    fireEvent.click(screen.getByTestId("chat-project-create"));

    expect(screen.getByTestId("new-project-modal")).toHaveAttribute(
      "data-offer-start-chat",
      "false",
    );
  });

  it("目录已是项目时「打开该项目」只把它绑到当前对话", async () => {
    chatState.threads = [{ id: "t-1", workspaceUuid: null, msgCount: 0 }];
    workspaceState.previewReconcile.mockResolvedValue({
      plan: {
        action: "idempotent_refresh",
        canonicalPath: "C:/alpha",
        requestedName: "Alpha",
        existingNames: ["Alpha"],
        markerUuid: "ws-alpha",
        proposedUuid: "ws-alpha",
        sourceUuid: null,
        boundThreadCount: 0,
        orphanThreadCount: 0,
        requiresConfirmation: false,
        conflictUuids: [],
      },
      scopeToken: { generation: 1 },
    });
    render(<ChatProjectSelector threadId="t-1" />);
    openDropdown();
    fireEvent.click(screen.getByTestId("chat-project-create"));
    fireEvent.click(screen.getByText("confirm-local"));

    fireEvent.click(await screen.findByText("open-existing-ws-alpha"));

    await waitFor(() =>
      expect(chatState.setThreadWorkspace).toHaveBeenCalledWith("t-1", "ws-alpha"),
    );
    expect(workspaceState.confirmReconcile).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("new-project-modal")).toBeNull());
  });

  it("对话已锁定项目时不提供新建入口", () => {
    chatState.threads = [{ id: "t-1", workspaceUuid: "ws-alpha", msgCount: 2 }];
    render(<ChatProjectSelector threadId="t-1" />);
    expect(screen.getByTestId("chat-project-locked")).toBeTruthy();
    expect(screen.queryByTestId("chat-project-trigger")).toBeNull();
    expect(screen.queryByTestId("chat-project-create")).toBeNull();
  });
});
