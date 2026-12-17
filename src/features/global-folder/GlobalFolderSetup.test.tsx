import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { initI18n } from "../../i18n";
import { createMockStore, type MockStoreHook } from "../../test/zustandMock";

interface WorkspaceState {
  state: { projects_home: string | null; projects_home_configured: boolean } | null;
  setHome: (path: string) => Promise<void>;
}

const setHome = vi.fn(async () => undefined);
const pickDirectoryPath = vi.fn(async (_options?: unknown) => "D:\\Projects\\Account-A");
let workspaceStore: MockStoreHook<WorkspaceState>;

vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (...args: unknown[]) => workspaceStore(...(args as [])),
}));

vi.mock("../../platform/dialog", () => ({
  pickDirectoryPath: (options?: unknown) => pickDirectoryPath(options),
}));

import { GlobalFolderSetup } from "./GlobalFolderSetup";

beforeEach(async () => {
  await initI18n("zh-CN");
  setHome.mockClear();
  pickDirectoryPath.mockClear();
  workspaceStore = createMockStore<WorkspaceState>({
    state: { projects_home: null, projects_home_configured: false },
    setHome,
  });
});

describe("GlobalFolderSetup", () => {
  it("没有跳过入口，选定目录后才能确认", async () => {
    const user = userEvent.setup();
    render(<GlobalFolderSetup />);

    expect(screen.queryByText(/跳过/)).not.toBeInTheDocument();
    const confirm = screen.getByRole("button", { name: "确认并继续" });
    expect(confirm).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "选择目录" }));
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(setHome).toHaveBeenCalledWith("D:\\Projects\\Account-A");
  });

  it("独立页面自带标题栏窗口按钮（可最大化，0007）；设置页内嵌时不带", () => {
    const { container, unmount } = render(<GlobalFolderSetup />);
    // 最小化 / 最大化 / 关闭三个窗口按钮。
    expect(container.querySelectorAll("[data-window-control='true']")).toHaveLength(3);
    unmount();

    const embedded = render(<GlobalFolderSetup settingsMode />);
    expect(embedded.container.querySelector("[data-window-control='true']")).toBeNull();
  });
});
