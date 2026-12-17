/**
 * 设置 → 插件各处：只锁「未签名安装开关写回配置」「注册表变更会驱动重新拉列表」
 * 「数据目录迁移」「Blob 配额写回」几条契约。三个子面板（创作模式 / 数据占用 / Worker
 * 运维）各有自己的数据通道，这里 stub 掉，否则本测试会退化成顺手测了整条插件链。
 *
 * 新结构里这些项分在「系统与插件 › 插件」（数据位置与文件上限在页尾「存储」区块）和
 * 「高级与诊断 › 插件开发」两页；这里把两页拼在一起渲染，断言不变。
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import {
  useConfigStore,
  type UserConfig,
  type UserConfigPatch,
} from "../../../../stores/configStore";

const { listPluginsMock, pickDirectoryPathMock, lifecycleHandlers } = vi.hoisted(() => ({
  listPluginsMock: vi.fn(),
  pickDirectoryPathMock: vi.fn(),
  lifecycleHandlers: [] as Array<() => void>,
}));

vi.mock("../../../knowledge-plugins/api", () => ({
  listPlugins: () => listPluginsMock(),
}));
vi.mock("../../../../platform/listen", () => ({
  listenPluginLifecycleEvent: (handler: () => void) => {
    lifecycleHandlers.push(handler);
    return Promise.resolve(() => {});
  },
}));
vi.mock("../../../../platform/dialog", () => ({
  pickDirectoryPath: () => pickDirectoryPathMock(),
}));
vi.mock("../../../plugin-studio/PluginStudioPanel", () => ({
  PluginStudioPanel: () => <div>studio-stub</div>,
}));
vi.mock("../../../knowledge-plugins/PluginStorageSummary", () => ({
  PluginStorageSummary: () => <div>storage-stub</div>,
}));
vi.mock("../../../plugin-workers", () => ({ PluginWorkerManager: () => <div>workers-stub</div> }));
vi.mock("../../../plugin-pages", () => ({ PluginNavVisibilitySettings: () => null }));
vi.mock("../../../plugin-window", () => ({ PluginWindowList: () => null }));

import { PluginDevPage, PluginsPage } from "./PluginsTab";

function PluginsTab() {
  return (
    <>
      <PluginDevPage />
      <PluginsPage />
    </>
  );
}

function baseConfig(allowUnsignedPlugins: boolean): UserConfig {
  return {
    knowledgeBasePath: "/kb",
    knowledgeBaseAvailability: "available",
    knowledgeBaseExternal: true,
    legacySharedKbPath: "/home/StablEdge/KnowledgeBase",
    legacySharedKbPresent: false,
    pluginDataPath: null,
    accessScope: "restricted",
    setupCompleted: true,
    outputRetentionDays: 30,
    aiRuntimeBudgetBytes: 1024,
    allowUnsignedPlugins,
    promptOverrides: [],
    pluginStudioEnabled: false,
    agentReadsUserTerminalLogs: true,
    pluginBlobItemLimitBytes: 64 * 1024 * 1024,
    pluginBlobTotalLimitBytes: 512 * 1024 * 1024,
  } as UserConfig;
}

describe("PluginsTab", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
    listPluginsMock.mockReset().mockResolvedValue([]);
    pickDirectoryPathMock.mockReset();
    lifecycleHandlers.length = 0;
  });

  it("未签名安装开关写回用户配置", async () => {
    const saveConfig = vi.fn().mockResolvedValue(undefined);
    useConfigStore.setState({ config: baseConfig(false), saveConfig } as never);

    render(<PluginsTab />);
    screen.getByRole("switch", { name: "允许安装未签名插件" }).click();

    await waitFor(() => expect(saveConfig).toHaveBeenCalledWith({ allowUnsignedPlugins: true }));
  });

  // 数据占用与 Worker 面按已装插件统计，装 / 启停 / 卸载后必须跟着重算。
  it("插件生命周期变更后重新拉取插件列表", async () => {
    useConfigStore.setState({ config: baseConfig(true), saveConfig: vi.fn() } as never);

    render(<PluginsTab />);
    await waitFor(() => expect(listPluginsMock).toHaveBeenCalledTimes(1));

    expect(lifecycleHandlers).toHaveLength(1);
    lifecycleHandlers[0]();
    await waitFor(() => expect(listPluginsMock).toHaveBeenCalledTimes(2));
  });

  it("选择新目录后迁移插件数据", async () => {
    const updatePluginDataPath = vi.fn().mockResolvedValue(null);
    pickDirectoryPathMock.mockResolvedValue("D:\\plugin-data");
    useConfigStore.setState({
      config: baseConfig(true),
      updatePluginDataPath,
    } as never);

    render(<PluginsTab />);
    screen.getByRole("button", { name: "更改" }).click();

    // 93ff09736：选完目录先弹确认，确认前不迁移。
    const confirm = await screen.findByRole("button", { name: "开始迁移" });
    expect(updatePluginDataPath).not.toHaveBeenCalled();
    confirm.click();
    await waitFor(() => expect(updatePluginDataPath).toHaveBeenCalledWith("D:\\plugin-data"));
  });

  // 支9b：迁移成功但有插件没能重启时，提示里列出这些插件，让用户手动启用。
  it("迁移后有插件没能重启时列出插件 id", async () => {
    const updatePluginDataPath = vi.fn().mockResolvedValue({
      success: true,
      files_moved: 3,
      unchanged: false,
      backup_path: null,
      old_dir_left: null,
      plugins_not_restarted: ["demo.plugin"],
    });
    pickDirectoryPathMock.mockResolvedValue("D:\\plugin-data");
    useConfigStore.setState({
      config: baseConfig(true),
      updatePluginDataPath,
    } as never);

    render(<PluginsTab />);
    screen.getByRole("button", { name: "更改" }).click();
    (await screen.findByRole("button", { name: "开始迁移" })).click();

    expect(await screen.findByText(/demo\.plugin/)).toBeInTheDocument();
  });

  it("Blob 单文件上限写回用户配置，另一项取写入时的最新值", async () => {
    // 宿主上总量上限已被别处改成 1024 MiB，渲染快照还是 512 MiB。
    const latest = { ...baseConfig(true), pluginBlobTotalLimitBytes: 1024 * 1024 * 1024 };
    const saved = vi.fn<(fields: Partial<UserConfig>) => void>();
    const saveConfig = vi.fn(async (patch: UserConfigPatch) => {
      saved(typeof patch === "function" ? patch(latest) : patch);
    });
    useConfigStore.setState({ config: baseConfig(true), saveConfig } as never);

    render(<PluginsTab />);
    const input = screen.getAllByRole("spinbutton")[0];
    const user = userEvent.setup();
    await user.clear(input);
    await user.type(input, "128");
    await user.tab();

    await waitFor(() =>
      expect(saved).toHaveBeenCalledWith({
        pluginBlobItemLimitBytes: 128 * 1024 * 1024,
        pluginBlobTotalLimitBytes: 1024 * 1024 * 1024,
      }),
    );
  });
});
