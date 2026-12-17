import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type {
  CompositeMemberInput,
  SshProfileInfo,
  SshProfileSaveRequest,
  WorkspaceInfo,
} from "../../../generated/commands";
import { pickDirectoryPath } from "../../../platform/dialog";
import { NewProjectModal } from "./NewProjectModal";

const { saveProfile, testDraft, trustHost } = vi.hoisted(() => ({
  saveProfile: vi.fn(),
  testDraft: vi.fn(async () => ({
    status: "ok",
    fingerprint: null,
    key_type: null,
    message: null,
  })),
  trustHost: vi.fn(async () => true),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) =>
      ({
        "sidebar.newProject": "新建项目",
        "sidebar.closeAria": "关闭",
        "sidebar.tabLocal": "本地目录",
        "sidebar.tabRemote": "SSH 远程目录",
        "sidebar.structureComposite": "多项目联调",
        "sidebar.projectLocation": "项目位置",
        "sidebar.noFolderSelected": "未选择文件夹",
        "sidebar.pickFolder": "选择文件夹",
        "sidebar.pickFolderTitle": "选择或新建项目文件夹",
        "sidebar.projectName": "项目名称",
        "sidebar.projectNamePlaceholder": "为此项目命名",
        "sidebar.cancel": "取消",
        "sidebar.createProject": "创建项目",
        "sidebar.createAndChat": "创建并开始对话",
        "sidebar.compositeName": "联调组名称",
        "sidebar.compositeNamePlaceholder": "例如：支付链路联调",
        "sidebar.compositeMembers": "成员项目",
        "sidebar.compositeRolePlaceholder": "职责",
        "sidebar.compositeCreate": "创建联调组",
        "ssh.empty": "暂无 SSH 连接，点击下方「添加连接」创建。",
        "ssh.action.add": "添加连接",
        "ssh.action.test": "测试连接",
        "ssh.form.addTitle": "添加 SSH 连接",
        "ssh.form.namePlaceholder": "名称（如：开发服务器）",
        "ssh.form.hostPlaceholder": "主机地址",
        "ssh.form.portPlaceholder": "端口",
        "ssh.form.usernamePlaceholder": "用户名",
        "ssh.form.authPassword": "密码认证",
        "ssh.form.authKey": "私钥认证",
        "ssh.form.passwordPlaceholder": "密码",
        "ssh.form.passphrasePlaceholder": "私钥口令（无口令可留空）",
        "ssh.form.secretHint": "凭据只写入系统凭据管理器，保存后不会回显。",
        "ssh.form.cancel": "取消",
        "ssh.form.save": "保存",
        "ssh.result.saveFailed": "保存失败，请重试",
      })[key] ?? key,
  }),
}));

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

vi.mock("../../../platform/dialog", () => ({
  pickDirectoryPath: vi.fn(),
  pickFilePath: vi.fn(),
}));

vi.mock("../../../stores/sshProfileStore", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  let profiles: SshProfileInfo[] = [];
  const listeners = new Set<() => void>();
  const load = vi.fn(async () => {});
  saveProfile.mockImplementation(async (request: SshProfileSaveRequest) => {
    const saved: SshProfileInfo = {
      id: "new-profile",
      name: request.name,
      host: request.host,
      port: request.port,
      username: request.username,
      auth_method: request.auth_method,
      private_key_path: request.private_key_path,
      has_secret: request.secret !== null,
      created_at: "now",
      updated_at: "now",
    };
    profiles = [saved];
    for (const listener of listeners) listener();
    return saved;
  });
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const useSshProfileStore = <T,>(
    selector: (state: {
      profiles: SshProfileInfo[];
      load: typeof load;
      save: typeof saveProfile;
      testDraft: typeof testDraft;
      trustHost: typeof trustHost;
    }) => T,
  ) =>
    React.useSyncExternalStore(
      subscribe,
      () => selector({ profiles, load, save: saveProfile, testDraft, trustHost }),
      () => selector({ profiles, load, save: saveProfile, testDraft, trustHost }),
    );

  return {
    SSH_AUTH_METHOD: { PASSWORD: "password", KEY: "key" },
    useSshProfileStore,
  };
});

vi.mock("./RemoteDirBrowser", () => ({
  RemoteDirBrowser: ({ profileId }: { profileId: string }) => (
    <div data-testid="remote-browser">{profileId}</div>
  ),
}));

function workspace(uuid: string, name: string, path: string, kind: "local" | "ssh"): WorkspaceInfo {
  return {
    uuid,
    name,
    path,
    kind,
    ssh_profile_id: kind === "ssh" ? `profile-${uuid}` : null,
    created_at: "1",
    last_opened_at: "1",
    is_pinned: false,
    availability: kind === "local" ? "available" : "unknown",
    archived_at: null,
  };
}

describe("NewProjectModal unified flow", () => {
  beforeEach(() => {
    vi.mocked(pickDirectoryPath).mockReset();
  });
  it("未保存配置先测试连接，成功后才保存并进入目录选择", async () => {
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /SSH/ }));
    fireEvent.click(screen.getByRole("button", { name: "添加连接" }));

    fireEvent.change(screen.getByPlaceholderText("名称（如：开发服务器）"), {
      target: { value: "Dev Server" },
    });
    fireEvent.change(screen.getByPlaceholderText("主机地址"), {
      target: { value: "example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("用户名"), {
      target: { value: "deploy" },
    });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => {
      expect(screen.getByTestId("remote-browser").textContent).toBe("new-profile");
    });
    expect(testDraft).toHaveBeenCalledTimes(1);
    expect(saveProfile).toHaveBeenCalledTimes(1);
    expect(testDraft.mock.invocationCallOrder[0]).toBeLessThan(
      saveProfile.mock.invocationCallOrder[0],
    );
  });

  it("「初始化 Git 仓库」默认不勾，勾选后随本地项目一起提交", async () => {
    vi.mocked(pickDirectoryPath).mockResolvedValue("D:\\new-app");
    const onConfirmLocal = vi.fn();
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        onConfirmLocal={onConfirmLocal}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const box = screen.getByTestId("new-project-init-git");
    expect(box).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => expect(screen.getByText("D:\\new-app")).toBeInTheDocument());
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));

    expect(onConfirmLocal).toHaveBeenCalledWith("D:\\new-app", "new-app", true, "create");
  });

  it("联调组成员里新建项目时不提供初始化 Git", () => {
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        offerGitInit={false}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("new-project-init-git")).not.toBeInTheDocument();
  });

  it("在同一新建项目弹窗中创建本地与 SSH 混合联调组", () => {
    const onConfirmComposite = vi.fn();
    render(
      <NewProjectModal
        saving={false}
        workspaces={[
          workspace("local", "桌面端", "D:\\desktop", "local"),
          workspace("ssh", "Linux API", "/srv/api", "ssh"),
        ]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={onConfirmComposite}
        onCancel={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "多项目联调" }));
    fireEvent.change(screen.getByPlaceholderText("例如：支付链路联调"), {
      target: { value: "跨主机联调" },
    });
    fireEvent.click(screen.getByLabelText(/桌面端/));
    fireEvent.click(screen.getByLabelText(/Linux API/));
    fireEvent.click(screen.getByRole("button", { name: "创建联调组" }));

    expect(onConfirmComposite).toHaveBeenCalledTimes(1);
    expect(
      onConfirmComposite.mock.calls[0][1].map(
        (member: CompositeMemberInput) => member.workspace_uuid,
      ),
    ).toEqual(["local", "ssh"]);
    expect(onConfirmComposite.mock.calls[0][2]).toBe("create");
  });

  it("系统选目录期间不因 Escape 或遮罩关闭弹窗，选完后路径仍写回", async () => {
    let resolvePick: (value: string | null) => void = () => {};
    vi.mocked(pickDirectoryPath).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePick = resolve;
        }),
    );
    const onCancel = vi.fn();
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => {
      expect(pickDirectoryPath).toHaveBeenCalledOnce();
    });

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "新建项目" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();

    resolvePick("D:\\proj");
    await waitFor(() => {
      expect(screen.getByTitle("D:\\proj")).toBeInTheDocument();
    });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("系统选目录期间右上角关闭仍可关掉弹窗", async () => {
    vi.mocked(pickDirectoryPath).mockReturnValue(new Promise(() => {}));
    const onCancel = vi.fn();
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => {
      expect(pickDirectoryPath).toHaveBeenCalledOnce();
    });

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("系统选目录期间取消仍可关掉弹窗", async () => {
    vi.mocked(pickDirectoryPath).mockReturnValue(new Promise(() => {}));
    const onCancel = vi.fn();
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={vi.fn()}
        onConfirmComposite={vi.fn()}
        onCancel={onCancel}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "选择文件夹" }));
    await waitFor(() => {
      expect(pickDirectoryPath).toHaveBeenCalledOnce();
    });

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
