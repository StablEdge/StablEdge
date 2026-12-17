/**
 * 能力页顶部「安装能力」判定为插件后，把包直接投给本组件：应当免掉第二次文件框、
 * 直接进权限审阅弹窗；用户取消后不得再自己弹回来。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginManifest } from "../../generated/commands";
import { PluginManagerSection } from "./PluginManagerSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

const pickFilePath = vi.fn(() => Promise.resolve(null));
const listPlugins = vi.hoisted(() => vi.fn(() => Promise.resolve<unknown[]>([])));
const previewInitialPermissions = vi.hoisted(() => vi.fn());
const installPlugin = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const setPluginEnabled = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("./api", () => ({
  listPlugins,
  uninstallPlugin: vi.fn(),
  installPlugin,
  setPluginEnabled,
}));
vi.mock("../plugin-workers", () => ({ PluginWorkerManager: () => null }));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/dialog", () => ({
  pickFilePath: (...args: unknown[]) => pickFilePath(...(args as [])),
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  previewPluginPackage: vi.fn(),
}));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("./PluginStorageSummary", () => ({ PluginStorageSummary: () => null }));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));
vi.mock("./PluginInstallPreview", () => ({
  PluginInstallPreview: ({
    onCancel,
    onConfirm,
    initialSelectedOptionalPermissions,
  }: {
    onCancel: () => void;
    onConfirm: (selection: [], enableAfterInstall: boolean, approveTrusted: boolean) => void;
    initialSelectedOptionalPermissions: string[];
  }) => {
    previewInitialPermissions(initialSelectedOptionalPermissions);
    return (
      <>
        <button type="button" onClick={onCancel}>
          preview-open
        </button>
        <button type="button" onClick={() => onConfirm([], false, false)}>
          install-only
        </button>
        <button type="button" onClick={() => onConfirm([], true, false)}>
          install-enable
        </button>
      </>
    );
  },
}));

const manifest = { plugin_id: "com.acme.demo", name: "Demo" } as unknown as PluginManifest;

beforeEach(() => {
  pickFilePath.mockClear();
  listPlugins.mockReset();
  listPlugins.mockResolvedValue([]);
  previewInitialPermissions.mockClear();
  installPlugin.mockClear();
  setPluginEnabled.mockClear();
});

describe("PluginManagerSection 外部投递的插件包", () => {
  it("直接进审阅弹窗，不再弹文件框", async () => {
    render(
      <PluginManagerSection
        mode="installed"
        pendingPackage={{ path: "/tmp/demo.seplugin", manifest }}
      />,
    );

    expect(await screen.findByText("preview-open")).toBeInTheDocument();
    expect(pickFilePath).not.toHaveBeenCalled();
  });

  it("取消后不自己弹回来——回调闭包每次渲染都换新的，不能靠它当去重键", async () => {
    const pending = { path: "/tmp/demo.seplugin", manifest };
    const view = render(
      <PluginManagerSection
        mode="installed"
        pendingPackage={pending}
        onPendingPackageHandled={() => {}}
      />,
    );

    fireEvent.click(await screen.findByText("preview-open"));
    expect(screen.queryByText("preview-open")).not.toBeInTheDocument();

    view.rerender(
      <PluginManagerSection
        mode="installed"
        pendingPackage={pending}
        onPendingPackageHandled={() => {}}
      />,
    );
    expect(screen.queryByText("preview-open")).not.toBeInTheDocument();
  });

  it("catalog 未加载列表时查询已安装记录并把旧 grant 传给升级预览", async () => {
    listPlugins.mockResolvedValue([
      {
        pluginId: "com.acme.demo",
        grantedPermissions: ["files.dialog"],
        hostPermissions: [{ permission: "net.fetch", granted: true }],
      },
    ]);

    render(
      <PluginManagerSection
        mode="catalog"
        pendingPackage={{ path: "/tmp/demo.seplugin", manifest }}
      />,
    );

    expect(await screen.findByText("preview-open")).toBeInTheDocument();
    expect(listPlugins).toHaveBeenCalled();
    expect(previewInitialPermissions).toHaveBeenLastCalledWith([
      { permission: "files.dialog" },
      { permission: "net.fetch", worker: "host" },
    ]);
  });

  it("仅安装不会自动启用", async () => {
    render(
      <PluginManagerSection
        mode="installed"
        pendingPackage={{ path: "/tmp/demo.seplugin", manifest }}
      />,
    );

    fireEvent.click(await screen.findByText("install-only"));

    await waitFor(() =>
      expect(installPlugin).toHaveBeenCalledWith("/tmp/demo.seplugin", false, [], false),
    );
    expect(setPluginEnabled).not.toHaveBeenCalled();
  });

  it("安装并启用会在安装成功后启用同一个插件", async () => {
    render(
      <PluginManagerSection
        mode="installed"
        pendingPackage={{ path: "/tmp/demo.seplugin", manifest }}
      />,
    );

    fireEvent.click(await screen.findByText("install-enable"));

    await waitFor(() =>
      expect(installPlugin).toHaveBeenCalledWith("/tmp/demo.seplugin", false, [], false),
    );
    await waitFor(() => expect(setPluginEnabled).toHaveBeenCalledWith("com.acme.demo", true));
    expect(installPlugin.mock.invocationCallOrder[0]).toBeLessThan(
      setPluginEnabled.mock.invocationCallOrder[0],
    );
  });
});
