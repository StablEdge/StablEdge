/**
 * 设置 › 已归档对话：只列自己归档的对话；恢复走共用的 restoreThreads（静默），成功提示由设置页出；彻底删除要二次确认，
 * 「取消」默认聚焦，宿主说「已不在归档里」时留在框里说明原因。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CommandError } from "../../../../platform/invoke";
import { useUndoToastStore } from "../../../../shared/ui/undoToastStore";
import { useChatStore } from "../../../../stores/chatStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { ArchivedThreadsTab } from "./ArchivedThreadsTab";

const api = vi.hoisted(() => ({
  restoreThreads: vi.fn<(...args: unknown[]) => Promise<boolean>>(),
  purgeArchivedThread: vi.fn<(id: string) => Promise<void>>(),
}));

vi.mock("../../../workspace-archive/archiveActions", () => ({
  restoreThreads: (...args: unknown[]) => api.restoreThreads(...args),
}));

vi.mock("./projectsApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./projectsApi")>()),
  purgeArchivedThread: (id: string) => api.purgeArchivedThread(id),
}));

function seed() {
  useWorkspaceStore.setState({ state: null });
  useChatStore.setState({
    threads: [
      { id: "a", title: "写周报", createdAt: 0, updatedAt: 0, archivedAt: 100 },
      { id: "b", title: "修 bug", createdAt: 0, updatedAt: 0, archivedAt: 300 },
      { id: "c", title: "没归档", createdAt: 0, updatedAt: 0 },
    ],
  });
}

async function choose(title: string, item: string) {
  const row = screen
    .getAllByTestId("archived-thread-row")
    .find((element) => within(element).queryByText(title))!;
  fireEvent.contextMenu(row, { clientX: 10, clientY: 10 });
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
}

describe("ArchivedThreadsTab", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    api.restoreThreads.mockReset().mockResolvedValue(true);
    api.purgeArchivedThread.mockReset().mockResolvedValue(undefined);
    useUndoToastStore.setState({ current: null });
    seed();
  });

  it("只列已归档的对话，按归档时间倒序", () => {
    render(<ArchivedThreadsTab />);
    const titles = screen
      .getAllByTestId("archived-thread-row")
      .map((row) => within(row).getAllByRole("cell")[0].textContent);
    expect(titles).toEqual(["修 bug", "写周报"]);
  });

  it("恢复：静默调共用 restoreThreads，成功后由设置页提示", async () => {
    render(<ArchivedThreadsTab />);
    await choose("写周报", "恢复");
    await waitFor(() => expect(api.restoreThreads).toHaveBeenCalledWith(["a"], { silent: true }));
    expect(await screen.findByText("已恢复「写周报」，侧栏里又能看到它了")).toBeInTheDocument();
  });

  it("恢复失败（共用动作已自行提示）时设置页不再报成功", async () => {
    api.restoreThreads.mockResolvedValueOnce(false);
    render(<ArchivedThreadsTab />);
    await choose("写周报", "恢复");
    await waitFor(() => expect(api.restoreThreads).toHaveBeenCalled());
    expect(screen.queryByTestId("projects-toast")).not.toBeInTheDocument();
  });

  it("彻底删除：二次确认，「取消」默认聚焦；确认后删除并提示", async () => {
    render(<ArchivedThreadsTab />);
    await choose("修 bug", "彻底删除…");

    const dialog = await screen.findByTestId("purge-thread-dialog");
    await waitFor(() =>
      expect(within(dialog).getByText("取消", { selector: "button" })).toHaveFocus(),
    );
    expect(api.purgeArchivedThread).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "彻底删除" }));
    await waitFor(() => expect(api.purgeArchivedThread).toHaveBeenCalledWith("b"));
    expect(await screen.findByText("已彻底删除「修 bug」")).toBeInTheDocument();
  });

  it("宿主回 THREAD_NOT_ARCHIVED：留在框里说明没删", async () => {
    api.purgeArchivedThread.mockRejectedValueOnce(
      new CommandError({ code: "THREAD_NOT_ARCHIVED", message: "x", retryable: false }),
    );
    render(<ArchivedThreadsTab />);
    await choose("修 bug", "彻底删除…");
    fireEvent.click(await screen.findByRole("button", { name: "彻底删除" }));

    expect(await screen.findByText(/已经不在归档里/)).toBeInTheDocument();
    expect(screen.getByTestId("purge-thread-dialog")).toBeInTheDocument();
  });
});
