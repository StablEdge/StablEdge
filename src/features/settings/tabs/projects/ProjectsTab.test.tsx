/**
 * 设置 › 项目（设计稿 §3.2）：已归档一节置顶、带计数的筛选、归档 / 恢复走侧栏共用的 archiveActions（运行中拒绝、
 * 撤销提示由它自己的用例覆盖）、删除后的提示出在共用 UndoToast 上、「打开项目」回到对话页。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../../generated/commands";
import { initI18n } from "../../../../i18n";
import { useUndoToastStore } from "../../../../shared/ui/undoToastStore";
import { useChatStore } from "../../../../stores/chatStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { SettingsHostContext } from "../../settingsHostContext";
import { ProjectsTab } from "./ProjectsTab";

const archive = vi.hoisted(() => ({
  archiveProject: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
  restoreProject: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
}));

vi.mock("../../../workspace-archive/archiveActions", () => ({
  archiveProject: (...args: unknown[]) => archive.archiveProject(...args),
  restoreProject: (...args: unknown[]) => archive.restoreProject(...args),
}));

function workspace(uuid: string, name: string, archivedAt: string | null): WorkspaceInfo {
  return {
    uuid,
    name,
    path: `D:\\code\\${uuid}`,
    created_at: "",
    last_opened_at: "2026-11-20T00:00:00Z",
    is_pinned: false,
    kind: "local",
    ssh_profile_id: null,
    availability: "available",
    archived_at: archivedAt,
  };
}

function seed(archived: boolean) {
  const workspaces = [workspace("p1", "Alpha", null)];
  if (archived) workspaces.push(workspace("p2", "Shelved", "2026-11-01T00:00:00Z"));
  useWorkspaceStore.setState({
    state: {
      mode: "workspace",
      projects_home: "D:/code",
      projects_home_configured: true,
      projects_home_availability: "available",
      active_workspace: null,
      workspaces,
    },
  });
  useChatStore.setState({
    threads: [
      { id: "old", title: "旧", createdAt: 0, updatedAt: 1, workspaceUuid: "p1" },
      { id: "new", title: "新", createdAt: 0, updatedAt: 9, workspaceUuid: "p1", archivedAt: 5 },
      { id: "mid", title: "中", createdAt: 0, updatedAt: 5, workspaceUuid: "p1" },
    ],
    streamingByThread: {},
  });
}

const rowOf = (name: string) =>
  screen.getAllByTestId("project-row").find((row) => within(row).queryByText(name))!;

async function choose(rowName: string, item: string) {
  fireEvent.contextMenu(rowOf(rowName), { clientX: 10, clientY: 10 });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("ProjectsTab", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    archive.archiveProject.mockReset().mockResolvedValue(true);
    archive.restoreProject.mockReset().mockResolvedValue(true);
    useUndoToastStore.setState({ current: null });
  });

  it("已归档一节在前，筛选按钮上带计数", () => {
    seed(true);
    render(<ProjectsTab />);

    const archived = screen.getByTestId("projects-archived-section");
    expect(within(archived).getByText("已归档 · 1")).toBeInTheDocument();
    expect(within(archived).getByText("侧栏里不显示，恢复后回到原位")).toBeInTheDocument();
    expect(within(archived).getByText("Shelved")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /全部/ })).toHaveTextContent("2");
    expect(screen.getByRole("radio", { name: /已归档/ })).toHaveTextContent("1");
  });

  it("没有已归档项目时，「已归档」筛选显示引导文案", () => {
    seed(false);
    render(<ProjectsTab />);
    fireEvent.click(screen.getByRole("radio", { name: /已归档/ }));
    expect(screen.getByText(/没有已归档的项目/)).toBeInTheDocument();
  });

  it("归档走共用 archiveProject，设置页里不带「在设置中查看」", async () => {
    seed(false);
    render(<ProjectsTab />);

    await choose("Alpha", "归档");

    await waitFor(() =>
      expect(archive.archiveProject).toHaveBeenCalledWith(
        { uuid: "p1", name: "Alpha" },
        { viewInSettings: false },
      ),
    );
  });

  it("已归档项目「恢复到侧栏」走共用 restoreProject", async () => {
    seed(true);
    render(<ProjectsTab />);

    await choose("Shelved", "恢复到侧栏");

    await waitFor(() =>
      expect(archive.restoreProject).toHaveBeenCalledWith({ uuid: "p2", name: "Shelved" }),
    );
  });

  it("设置页自己的提示出在页内挂的 UndoToastHost 上", async () => {
    seed(false);
    render(<ProjectsTab />);

    useUndoToastStore.getState().show({ message: "提示在这", testId: "projects-toast" });

    expect(await screen.findByTestId("projects-toast")).toHaveTextContent("提示在这");
  });

  it("「打开项目」切到最近一条没归档的对话，并回到对话页", async () => {
    seed(false);
    const switchThread = vi.fn();
    useChatStore.setState({ switchThread });
    const showChat = vi.fn();
    render(
      <SettingsHostContext.Provider value={{ showChat }}>
        <ProjectsTab />
      </SettingsHostContext.Provider>,
    );

    await choose("Alpha", "打开项目");

    await waitFor(() => expect(switchThread).toHaveBeenCalledWith("mid"));
    expect(showChat).toHaveBeenCalledTimes(1);
  });
});
