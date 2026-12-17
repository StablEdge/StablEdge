import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SshProfileInfo, SshProfileSaveRequest } from "../../../generated/commands";
import { NewProjectModal } from "./NewProjectModal";

const { saveProfile, sshState, testDraft, trustHost } = vi.hoisted(() => ({
  saveProfile: vi.fn(),
  sshState: { profiles: [] as SshProfileInfo[] },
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
        "sidebar.projectNamePlaceholder": "为此项目命名",
        "sidebar.createProject": "创建项目",
        "ssh.action.add": "添加连接",
        "ssh.action.test": "测试连接",
        "ssh.form.namePlaceholder": "名称（如：开发服务器）",
        "ssh.form.hostPlaceholder": "主机地址",
        "ssh.form.usernamePlaceholder": "用户名",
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
    sshState.profiles = [saved];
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
      () => selector({ ...sshState, load, save: saveProfile, testDraft, trustHost }),
      () => selector({ ...sshState, load, save: saveProfile, testDraft, trustHost }),
    );

  return {
    SSH_AUTH_METHOD: { PASSWORD: "password", KEY: "key" },
    useSshProfileStore,
  };
});

// 目录浏览器换成一个可直接输入路径的框，方便驱动「选路径 → 项目名联动」。
vi.mock("./RemoteDirBrowser", () => ({
  RemoteDirBrowser: ({
    profileId,
    onPathChange,
  }: {
    profileId: string;
    onPathChange: (path: string) => void;
  }) => (
    <>
      <div data-testid="remote-browser">{profileId}</div>
      <input data-testid="remote-path" onChange={(e) => onPathChange(e.target.value)} />
    </>
  ),
}));

describe("NewProjectModal 远程项目名预填（Q485）", () => {
  const existingProfile: SshProfileInfo = {
    id: "p-prod",
    name: "生产机",
    host: "prod.example.com",
    port: 22,
    username: "ubuntu",
    auth_method: "password",
    private_key_path: null,
    has_secret: true,
    created_at: "1",
    updated_at: "1",
  };

  beforeEach(() => {
    sshState.profiles = [existingProfile];
  });

  function renderRemote(onConfirmRemote = vi.fn()) {
    render(
      <NewProjectModal
        saving={false}
        workspaces={[]}
        sources={["remote"]}
        onConfirmLocal={vi.fn()}
        onConfirmRemote={onConfirmRemote}
        onConfirmComposite={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
  }

  const projectNameInput = () => screen.getByPlaceholderText<HTMLInputElement>("为此项目命名");
  const choosePath = (path: string) =>
    fireEvent.change(screen.getByTestId("remote-path"), { target: { value: path } });

  it("弹窗内新建连接后用连接名预填项目名，之后选路径不再覆盖", async () => {
    const onConfirmRemote = vi.fn();
    renderRemote(onConfirmRemote);

    fireEvent.click(screen.getByRole("button", { name: "添加连接" }));
    fireEvent.change(screen.getByPlaceholderText("名称（如：开发服务器）"), {
      target: { value: "我的服务器" },
    });
    fireEvent.change(screen.getByPlaceholderText("主机地址"), {
      target: { value: "example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("用户名"), { target: { value: "deploy" } });
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => expect(screen.getByTestId("remote-browser")).toBeInTheDocument());
    expect(projectNameInput().value).toBe("我的服务器");

    choosePath("/home/deploy");
    choosePath("/home/deploy/proj");
    expect(projectNameInput().value).toBe("我的服务器");

    fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
    expect(onConfirmRemote).toHaveBeenCalledWith(
      "new-profile",
      "/home/deploy/proj",
      "我的服务器",
      "create",
    );
  });

  it("选已有连接的 home 目录时用连接名而不是 ssh 用户名，其他路径仍取末段", () => {
    renderRemote();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: existingProfile.id } });

    choosePath("/home/ubuntu");
    expect(projectNameInput().value).toBe("生产机");

    choosePath("/srv/api");
    expect(projectNameInput().value).toBe("api");
  });

  it("手动填写的项目名在换路径后保持不变", () => {
    renderRemote();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: existingProfile.id } });

    fireEvent.change(projectNameInput(), { target: { value: "自定义名" } });
    choosePath("/home/ubuntu");
    choosePath("/srv/api");
    expect(projectNameInput().value).toBe("自定义名");
  });
});
