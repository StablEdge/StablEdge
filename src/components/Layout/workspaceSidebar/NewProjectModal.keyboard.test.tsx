import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WorkspaceInfo } from "../../../generated/commands";
import { pickDirectoryPath } from "../../../platform/dialog";
import { NewProjectModal } from "./NewProjectModal";
import type { NewProjectModalProps } from "./newProjectModalModel";

const TEXT: Record<string, string> = {
  "sidebar.newProject": "新建项目",
  "sidebar.closeAria": "关闭",
  "sidebar.tabLocal": "本地目录",
  "sidebar.tabRemote": "SSH 远程目录",
  "sidebar.structureComposite": "多项目联调",
  "sidebar.pickFolder": "选择文件夹",
  "sidebar.projectNamePlaceholder": "为此项目命名",
  "sidebar.compositeNamePlaceholder": "例如：支付链路联调",
  "sidebar.cancel": "取消",
  "sidebar.createProject": "创建项目",
  "sidebar.compositeCreate": "创建联调组",
  "sidebar.createAndChat": "创建并开始对话",
  "sidebar.enterHint": "创建并开始对话",
  "sidebar.creatingProject": "创建中…",
  "sidebar.createFailed": "创建失败：{{error}}",
  "sidebar.errPickFolder": "请先选择项目文件夹",
  "sidebar.errNameRequired": "请输入项目名称",
  "sidebar.errCompositeMembers": "请至少选择 {{min}} 个成员项目",
  "sidebar.errAlreadyProject": "这个文件夹已经是项目「{{name}}」",
  "sidebar.openThatProject": "打开该项目",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      (TEXT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name])),
  }),
}));
vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("../../../platform/dialog", () => ({
  pickDirectoryPath: vi.fn(),
  pickFilePath: vi.fn(),
}));
vi.mock("../../../stores/sshProfileStore", () => ({
  SSH_AUTH_METHOD: { PASSWORD: "password", KEY: "key" },
  useSshProfileStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      profiles: [],
      load: async () => {},
      save: vi.fn(),
      testDraft: vi.fn(),
      trustHost: vi.fn(),
    }),
}));
vi.mock("./RemoteDirBrowser", () => ({
  RemoteDirBrowser: () => <div data-testid="remote-browser" />,
}));

const FOLDER = "D:\\new-app";

function workspace(uuid: string, name: string): WorkspaceInfo {
  return {
    uuid,
    name,
    path: `D:\\${uuid}`,
    kind: "local",
    ssh_profile_id: null,
    created_at: "1",
    last_opened_at: "1",
    is_pinned: false,
    availability: "available",
    archived_at: null,
  };
}

function renderModal(overrides: Partial<NewProjectModalProps> = {}) {
  const props: NewProjectModalProps = {
    saving: false,
    workspaces: [],
    onConfirmLocal: vi.fn(),
    onConfirmRemote: vi.fn(),
    onConfirmComposite: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  const view = render(<NewProjectModal {...props} />);
  return { ...view, props };
}

async function pickFolder() {
  vi.mocked(pickDirectoryPath).mockResolvedValue(FOLDER);
  fireEvent.click(screen.getByRole("button", { name: "选择文件夹" }));
  await waitFor(() => expect(screen.getByTitle(FOLDER)).toBeInTheDocument());
}

const nameInput = () => screen.getByPlaceholderText<HTMLInputElement>("为此项目命名");

describe("NewProjectModal 页脚、键盘与校验（设计稿 §2）", () => {
  beforeEach(() => {
    vi.mocked(pickDirectoryPath).mockReset();
  });

  it("页脚两个按钮各按自己的方式提交", async () => {
    const { props } = renderModal();
    expect(screen.getByTestId("new-project-enter-hint")).toBeInTheDocument();
    await pickFolder();

    fireEvent.click(screen.getByTestId("new-project-start-chat"));
    fireEvent.click(screen.getByTestId("new-project-create"));

    expect(vi.mocked(props.onConfirmLocal).mock.calls).toEqual([
      [FOLDER, "new-app", false, "startChat"],
      [FOLDER, "new-app", false, "create"],
    ]);
  });

  it("名称框里按 Enter = 创建并开始对话；输入法组字时的 Enter 不提交", async () => {
    const { props } = renderModal();
    await pickFolder();

    fireEvent.keyDown(nameInput(), { key: "Enter", isComposing: true });
    fireEvent.keyDown(nameInput(), { key: "Enter", keyCode: 229 });
    expect(props.onConfirmLocal).not.toHaveBeenCalled();

    fireEvent.keyDown(nameInput(), { key: "Enter" });
    expect(props.onConfirmLocal).toHaveBeenCalledWith(FOLDER, "new-app", false, "startChat");
  });

  it("打开时焦点在卡片上，卡片空白处 Enter 也触发主按钮；焦点在其他按钮上时不接管", async () => {
    const { props } = renderModal();
    const card = screen.getByTestId("new-project-card");
    expect(card).toHaveFocus();
    await pickFolder();

    fireEvent.keyDown(screen.getByRole("button", { name: "选择文件夹" }), { key: "Enter" });
    expect(props.onConfirmLocal).not.toHaveBeenCalled();

    fireEvent.keyDown(card, { key: "Enter" });
    expect(props.onConfirmLocal).toHaveBeenCalledWith(FOLDER, "new-app", false, "startChat");
  });

  it("空表单提交时字段报红、焦点跳到第一个出错的字段，改正后错误消失", async () => {
    const { props } = renderModal();
    fireEvent.click(screen.getByTestId("new-project-start-chat"));

    expect(props.onConfirmLocal).not.toHaveBeenCalled();
    expect(screen.getByText("请先选择项目文件夹")).toBeInTheDocument();
    expect(screen.getByText("请输入项目名称")).toBeInTheDocument();
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "选择文件夹" })).toHaveFocus();

    await pickFolder();
    expect(nameInput().value).toBe("new-app");
    expect(screen.queryByText("请先选择项目文件夹")).toBeNull();
    expect(screen.queryByText("请输入项目名称")).toBeNull();
    expect(nameInput()).not.toHaveAttribute("aria-invalid");
  });

  it("联调组成员不够时报错并带上最少成员数", () => {
    const { props } = renderModal({ workspaces: [workspace("a", "甲"), workspace("b", "乙")] });
    fireEvent.click(screen.getByRole("button", { name: "多项目联调" }));
    fireEvent.change(screen.getByPlaceholderText("例如：支付链路联调"), {
      target: { value: "联调" },
    });
    fireEvent.click(screen.getByTestId("new-project-create"));

    expect(props.onConfirmComposite).not.toHaveBeenCalled();
    expect(screen.getByText(/请至少选择 \d+ 个成员项目/)).toBeInTheDocument();
  });

  it("不提供「创建并开始对话」时只剩「创建项目」，Enter 也按它提交", async () => {
    const { props } = renderModal({ offerStartChat: false });
    expect(screen.queryByTestId("new-project-start-chat")).toBeNull();
    expect(screen.queryByTestId("new-project-enter-hint")).toBeNull();
    await pickFolder();

    fireEvent.keyDown(nameInput(), { key: "Enter" });
    expect(props.onConfirmLocal).toHaveBeenCalledWith(FOLDER, "new-app", false, "create");
  });

  it("创建中：被点的按钮转圈，按钮和输入都禁用，Escape 和遮罩都不关弹窗", async () => {
    const { props, rerender } = renderModal();
    await pickFolder();
    fireEvent.click(screen.getByTestId("new-project-start-chat"));
    rerender(<NewProjectModal {...props} saving />);

    expect(screen.getByTestId("new-project-start-chat")).toHaveTextContent("创建中…");
    expect(screen.getByTestId("new-project-create")).toHaveTextContent("创建项目");
    expect(screen.getByTestId("new-project-start-chat")).toBeDisabled();
    expect(screen.getByTestId("new-project-create")).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(nameInput()).toBeDisabled();

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it("后端失败时显示「创建失败：…」，两个按钮都能重试", async () => {
    const { props } = renderModal({ error: "boom" });
    expect(screen.getByText("创建失败：boom")).toBeInTheDocument();
    await pickFolder();

    fireEvent.click(screen.getByTestId("new-project-create"));
    expect(props.onConfirmLocal).toHaveBeenCalledWith(FOLDER, "new-app", false, "create");
  });

  it("目录已是项目时在文件夹下报错，点「打开该项目」交给调用方", () => {
    const onOpenExistingProject = vi.fn();
    renderModal({
      existingProject: { uuid: "ws-demo", name: "Demo", archived: false },
      onOpenExistingProject,
    });

    expect(screen.getByText("这个文件夹已经是项目「Demo」")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "选择文件夹" })).toHaveFocus();
    fireEvent.click(screen.getByTestId("new-project-open-existing"));
    expect(onOpenExistingProject).toHaveBeenCalledOnce();
  });
});
