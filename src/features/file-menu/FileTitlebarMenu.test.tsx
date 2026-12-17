/**
 * 标题栏「文件」菜单：展开方式与各项去向。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FILE_MENU_I18N, FILE_MENU_TESTID } from "./constants";
import { FileTitlebarMenu } from "./FileTitlebarMenu";

const mocks = vi.hoisted(() => ({
  openThreadInNewWindow: vi.fn(),
  pickFilePath: vi.fn(),
  openFileChip: vi.fn(),
  openCreate: vi.fn(),
  workspaces: {
    state: {
      workspaces: [{ uuid: "ws-own", name: "Own", kind: "local" }],
      active_workspace: { uuid: "ws-own" },
    },
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../i18n/t", () => ({ tNs: (_ns: string, key: string) => key }));
vi.mock("../../platform/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../multi-window/threadOwners", () => ({
  openThreadInNewWindow: mocks.openThreadInNewWindow,
}));
vi.mock("../../platform/dialog", () => ({ pickFilePath: mocks.pickFilePath }));
vi.mock("../chat/chips/chatChipOpeners", () => ({ openFileChip: mocks.openFileChip }));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (select: (state: typeof mocks.workspaces) => unknown) =>
    select(mocks.workspaces),
}));
vi.mock("../workspace-create/useProjectCreation", () => ({
  useProjectCreation: () => ({ openCreate: mocks.openCreate }),
}));
vi.mock("../workspace-create/ProjectCreationDialogs", () => ({
  ProjectCreationDialogs: () => null,
}));

function renderMenu() {
  const props = { menuHighlighted: false, onOpenSettings: vi.fn(), onShowChat: vi.fn() };
  render(<FileTitlebarMenu {...props} />);
  return props;
}

function openMenu() {
  fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.MENU));
  return screen.getByRole("menu");
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.openThreadInNewWindow.mockResolvedValue(true);
});

describe("FileTitlebarMenu 展开", () => {
  it("触发按钮带 aria-haspopup / aria-label，菜单项按约定顺序排列", () => {
    renderMenu();
    const trigger = screen.getByTestId(FILE_MENU_TESTID.MENU);
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-label", FILE_MENU_I18N.TITLE);
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    openMenu();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("menuitem").map((item) => item.dataset.testid)).toEqual([
      FILE_MENU_TESTID.NEW_WINDOW,
      FILE_MENU_TESTID.OPEN_FILE,
      FILE_MENU_TESTID.NEW_PROJECT,
      FILE_MENU_TESTID.SETTINGS,
    ]);
  });

  it("图形版不再带终端版（Q-296）：菜单里没有「打开 TUI」", () => {
    renderMenu();
    openMenu();
    expect(screen.queryByTestId("file-menu-open-tui")).not.toBeInTheDocument();
  });

  it("键盘可操作：Enter 展开，Escape 收起", async () => {
    const user = userEvent.setup();
    renderMenu();
    screen.getByTestId(FILE_MENU_TESTID.MENU).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("menu")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });
});

describe("FileTitlebarMenu 各项", () => {
  it("设置：走原「设置」按钮的回调", () => {
    const props = renderMenu();
    openMenu();
    fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.SETTINGS));
    expect(props.onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("新建窗口：直接开空窗口（threadId=null）并收起菜单", async () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.NEW_WINDOW));
    expect(mocks.openThreadInNewWindow).toHaveBeenCalledTimes(1);
    expect(mocks.openThreadInNewWindow).toHaveBeenCalledWith(null);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("打开文件：选中后按文件包裹的规则打开，并切回对话页", async () => {
    mocks.pickFilePath.mockResolvedValue("C:\\work\\a.md");
    const props = renderMenu();
    openMenu();
    fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.OPEN_FILE));
    await waitFor(() => expect(mocks.openFileChip).toHaveBeenCalledWith("C:\\work\\a.md"));
    expect(props.onShowChat).toHaveBeenCalledTimes(1);
  });

  it("打开文件：取消选择时什么也不做", async () => {
    mocks.pickFilePath.mockResolvedValue(null);
    const props = renderMenu();
    openMenu();
    fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.OPEN_FILE));
    await waitFor(() => expect(mocks.pickFilePath).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.openFileChip).not.toHaveBeenCalled();
    expect(props.onShowChat).not.toHaveBeenCalled();
  });

  it("新建项目：打开新建项目弹窗", () => {
    renderMenu();
    openMenu();
    fireEvent.click(screen.getByTestId(FILE_MENU_TESTID.NEW_PROJECT));
    expect(mocks.openCreate).toHaveBeenCalledTimes(1);
  });
});
