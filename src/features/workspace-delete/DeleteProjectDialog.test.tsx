/**
 * 删除项目确认框（设计稿 §3.3）：取消默认聚焦、写明对话数与保留的目录、有对话在跑时警告并改成
 * 「停止并删除」、成功后关闭并回报对话数、失败时留在框里报错。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useChatStore } from "../../stores/chatStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";
import { DeleteProjectDialog } from "./DeleteProjectDialog";

const remove = vi.hoisted(() => ({ fn: vi.fn<(uuid: string) => Promise<void>>() }));

vi.mock("./deleteProject", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./deleteProject")>()),
  deleteProjectWithThreads: (uuid: string) => remove.fn(uuid),
}));

const LOCAL = { uuid: "p1", name: "Alpha", path: "D:\\code\\alpha", kind: "local" };

function seedThreads(running: Record<string, { turnId: string; streamId: string }> = {}) {
  useChatStore.setState({
    threads: [
      { id: "a", title: "写周报", createdAt: 0, updatedAt: 0, workspaceUuid: "p1" },
      { id: "b", title: "修 bug", createdAt: 0, updatedAt: 0, workspaceUuid: "p1" },
      { id: "c", title: "别的项目", createdAt: 0, updatedAt: 0, workspaceUuid: "p2" },
    ],
    streamingByThread: running,
  });
}

describe("DeleteProjectDialog", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    remove.fn.mockReset();
    remove.fn.mockResolvedValue(undefined);
    useRemoteTurnStore.setState({ busyThreads: {} });
    seedThreads();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("「取消」默认聚焦；写明名下对话数和本机目录", async () => {
    render(<DeleteProjectDialog workspace={LOCAL} onClose={() => {}} />);

    // 要的是底栏那个有文字的「取消」按钮。
    await waitFor(() => expect(screen.getByText("取消", { selector: "button" })).toHaveFocus());
    expect(screen.getByText("删除项目「Alpha」？")).toBeInTheDocument();
    expect(screen.getByText("2 个对话")).toBeInTheDocument();
    expect(screen.getByText(/原样保留在磁盘上/)).toBeInTheDocument();
    expect(screen.getByText("D:\\code\\alpha")).toBeInTheDocument();
    expect(screen.queryByTestId("delete-project-running")).toBeNull();
    expect(screen.getByRole("button", { name: "删除项目" })).toBeInTheDocument();
  });

  it("SSH 项目写「保留在服务器上」，联调组写「只删除这个联调组」", () => {
    const ssh = render(
      <DeleteProjectDialog
        workspace={{ ...LOCAL, kind: "ssh", path: "/srv/a" }}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText(/原样保留在服务器上/)).toBeInTheDocument();
    ssh.unmount();
    render(<DeleteProjectDialog workspace={{ ...LOCAL, kind: "composite" }} onClose={() => {}} />);
    expect(screen.getByText(/只删除这个联调组/)).toBeInTheDocument();
  });

  it("有对话在跑：顶部警告，按钮变成「停止并删除」；渠道轮次也算", () => {
    seedThreads({ a: { turnId: "t", streamId: "s" } });
    const view = render(<DeleteProjectDialog workspace={LOCAL} onClose={() => {}} />);
    expect(screen.getByTestId("delete-project-running")).toHaveTextContent("「写周报」正在运行");
    expect(screen.getByRole("button", { name: "停止并删除" })).toBeInTheDocument();

    act(() => useRemoteTurnStore.setState({ busyThreads: { b: true } }));
    view.rerender(<DeleteProjectDialog workspace={LOCAL} onClose={() => {}} />);
    expect(screen.getByTestId("delete-project-running")).toHaveTextContent("等 2 个对话正在运行");
  });

  it("确认后删除、关闭并回报对话数", async () => {
    const onClose = vi.fn();
    const onDeleted = vi.fn();
    render(<DeleteProjectDialog workspace={LOCAL} onClose={onClose} onDeleted={onDeleted} />);

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(2));
    expect(remove.fn).toHaveBeenCalledWith("p1");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("删除失败：留在框里显示原因，按钮恢复可点", async () => {
    remove.fn.mockRejectedValueOnce(new Error("磁盘忙"));
    const onClose = vi.fn();
    render(<DeleteProjectDialog workspace={LOCAL} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "删除项目" }));

    expect(await screen.findByText("删除失败：磁盘忙")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "删除项目" })).toBeEnabled();
  });
});
