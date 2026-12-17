import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import type { WorkspaceInfo } from "../../../generated/commands";

interface DrawerStubProps {
  title: string;
  threads: Thread[];
  threadMeta?: (thread: Thread) => string | undefined;
  onCreateThread?: () => void;
}

const create = vi.hoisted(() => ({
  busy: false,
  picking: false,
  workspace: null,
  repos: null,
  error: null as null | { key: string; detail?: string },
  start: vi.fn(),
  pickWorkspace: vi.fn(),
  pickRepo: vi.fn(),
  back: vi.fn(),
  cancelPick: vi.fn(),
  clearError: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../components/Layout/workspaceSidebar/WorkspaceDrawer", () => ({
  WorkspaceDrawer: ({ title, threads, threadMeta, onCreateThread }: DrawerStubProps) => (
    <div>
      <span>{title}</span>
      <span data-testid="count">{threads.length}</span>
      {threads.map((thread) => (
        <span key={thread.id} data-testid={`meta-${thread.id}`}>
          {threadMeta?.(thread)}
        </span>
      ))}
      <button type="button" onClick={onCreateThread}>
        plus
      </button>
    </div>
  ),
}));
vi.mock("../../../stores/sidebarFloatingStore", () => ({ useHoldSidebarFloating: () => {} }));
vi.mock("./CicdProjectPickerModal", () => ({
  CicdProjectPickerModal: () => <div data-testid="picker" />,
}));
vi.mock("./useCreateCicdConversation", () => ({ useCreateCicdConversation: () => create }));
vi.mock("./cicdConversationStore", () => ({
  useCicdConversationStore: (select: (s: unknown) => unknown) =>
    select({ byThread: { t1: { threadId: "t1", workspaceUuid: "ws-1" } } }),
}));

import { CicdConversationDrawer } from "./CicdConversationDrawer";

const noop = () => {};
const renderDrawer = () =>
  render(
    <CicdConversationDrawer
      threads={[{ id: "t1" } as Thread]}
      workspaces={[{ uuid: "ws-1", name: "island" } as WorkspaceInfo]}
      expanded
      onToggle={noop}
      activeThreadId={null}
      onSwitch={noop}
      onDelete={noop}
      onRename={noop}
      onTogglePin={noop}
      isRunning={false}
    />,
  );

beforeEach(() => {
  vi.clearAllMocks();
  create.picking = false;
  create.error = null;
});

describe("CicdConversationDrawer", () => {
  it("行内标出所属项目名，「+」交给新建流程", () => {
    renderDrawer();
    expect(screen.getByText("cicd.conversations.drawer")).toBeTruthy();
    expect(screen.getByTestId("meta-t1").textContent).toBe("island");
    fireEvent.click(screen.getByText("plus"));
    expect(create.start).toHaveBeenCalledTimes(1);
  });

  it("需要选项目时显示选择框；出错且未在选择时在抽屉下提示", () => {
    create.picking = true;
    const { unmount } = renderDrawer();
    expect(screen.getByTestId("picker")).toBeTruthy();
    unmount();

    create.picking = false;
    create.error = { key: "cicd.error.CICD_NOT_A_REPO" };
    renderDrawer();
    expect(screen.queryByTestId("picker")).toBeNull();
    expect(screen.getByTestId("cicd-conversation-error")).toBeTruthy();
  });
});
