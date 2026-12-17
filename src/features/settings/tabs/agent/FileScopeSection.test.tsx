/**
 * 设置 → Agent → 文件访问：锁「Agent 读终端日志」开关与「文件访问范围」
 * 下拉的显示与写回。两处都只提交自己那一个字段，不能带上整份旧配置；保存失败要
 * 把原因交给页面状态行，而不是静默吞掉（缺陷 0104：切到全局后弹回受限）。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { useConfigStore, type UserConfig } from "../../../../stores/configStore";
import { FileScopeSection } from "./FileScopeSection";

const caps = vi.hoisted(() => ({ tuiBridge: true }));
vi.mock("../../../../platform/buildFlavor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../platform/buildFlavor")>();
  return {
    ...actual,
    BUILD_CAPS: {
      ...actual.BUILD_CAPS,
      get TUI_BRIDGE() {
        return caps.tuiBridge;
      },
    },
  };
});

const TOGGLE_NAME = "Agent 读终端日志";
const SCOPE_RESTRICTED_LABEL = "受限模式";
const SCOPE_FULL_LABEL = "全局模式";
const CLI_READ_ONLY_LABEL = "只读";
const CLI_WRITE_LABEL = "可改项目内文件";
const CLI_LOOSER_WARNING = /直接替你批准操作/;

function baseConfig(agentReadsUserTerminalLogs: boolean): UserConfig {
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
    allowUnsignedPlugins: true,
    promptOverrides: [],
    pluginStudioEnabled: false,
    agentReadsUserTerminalLogs,
    pluginBlobItemLimitBytes: 64 * 1024 * 1024,
    pluginBlobTotalLimitBytes: 512 * 1024 * 1024,
  } as UserConfig;
}

async function pickScope(label: string) {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(SCOPE_RESTRICTED_LABEL) }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(label) }));
}

describe("FileScopeSection", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });

  it("开关反映当前配置", () => {
    useConfigStore.setState({ config: baseConfig(true), saving: false } as never);
    render(<FileScopeSection onError={vi.fn()} />);
    expect(screen.getByRole("switch", { name: TOGGLE_NAME })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("关闭开关只写回这一个字段", async () => {
    const saveConfig = vi.fn().mockResolvedValue(undefined);
    useConfigStore.setState({ config: baseConfig(true), saving: false, saveConfig } as never);

    render(<FileScopeSection onError={vi.fn()} />);
    screen.getByRole("switch", { name: TOGGLE_NAME }).click();

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith({ agentReadsUserTerminalLogs: false }),
    );
  });

  it("保存中禁用开关", () => {
    useConfigStore.setState({ config: baseConfig(false), saving: true } as never);
    render(<FileScopeSection onError={vi.fn()} />);
    expect(screen.getByRole("switch", { name: TOGGLE_NAME })).toBeDisabled();
  });

  it("切到全局模式提交 access scope", async () => {
    const updateScope = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    useConfigStore.setState({ config: baseConfig(true), saving: false, updateScope } as never);

    render(<FileScopeSection onError={onError} />);
    await pickScope(SCOPE_FULL_LABEL);

    await waitFor(() => expect(updateScope).toHaveBeenCalledWith("full"));
    expect(onError).not.toHaveBeenCalled();
  });

  it("全局档行内不再重复「整台电脑」，由列表下的提示框说；受限档行内仍写范围", () => {
    const full = { ...baseConfig(true), accessScope: "full" } as UserConfig;
    useConfigStore.setState({ config: full, saving: false } as never);
    const { unmount } = render(<FileScopeSection onError={vi.fn()} />);
    expect(document.body.textContent).not.toContain("整台电脑");
    expect(screen.getByText(/始终受保护/)).toBeTruthy();
    unmount();

    useConfigStore.setState({ config: baseConfig(true), saving: false } as never);
    render(<FileScopeSection onError={vi.fn()} />);
    expect(screen.getByText("仅知识库和用户数据目录")).toBeTruthy();
    expect(screen.queryByText(/始终受保护/)).toBeNull();
  });

  it("切换范围失败时把原因交给页面状态行，不静默吞掉", async () => {
    const updateScope = vi.fn().mockRejectedValue(new Error("SCOPE_SAVE_BOOM"));
    const onError = vi.fn();
    useConfigStore.setState({ config: baseConfig(true), saving: false, updateScope } as never);

    render(<FileScopeSection onError={onError} />);
    await pickScope(SCOPE_FULL_LABEL);

    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(onError.mock.calls[0][0]).toContain("SCOPE_SAVE_BOOM");
  });

  it("命令行无人值守权限：缺省按只读显示、不带警示；改档只写回这一个字段", async () => {
    const saveConfig = vi.fn().mockResolvedValue(undefined);
    useConfigStore.setState({ config: baseConfig(true), saving: false, saveConfig } as never);

    render(<FileScopeSection onError={vi.fn()} />);
    expect(screen.queryByText(CLI_LOOSER_WARNING)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: new RegExp(CLI_READ_ONLY_LABEL) }));
    fireEvent.click(await screen.findByRole("option", { name: new RegExp(CLI_WRITE_LABEL) }));

    await waitFor(() =>
      expect(saveConfig).toHaveBeenCalledWith({ cliUnattendedProfile: "workspace-write" }),
    );
  });

  it("没有终端桥的形态（Me）不显示命令行无人值守这一行，其余两行照常", () => {
    caps.tuiBridge = false;
    try {
      useConfigStore.setState({ config: baseConfig(true), saving: false } as never);
      render(<FileScopeSection onError={vi.fn()} />);
      expect(screen.queryByRole("button", { name: new RegExp(CLI_READ_ONLY_LABEL) })).toBeNull();
      expect(screen.getByRole("button", { name: new RegExp(SCOPE_RESTRICTED_LABEL) })).toBeTruthy();
    } finally {
      caps.tuiBridge = true;
    }
  });

  it("命令行无人值守权限比只读宽时行内常显警示", () => {
    const full = { ...baseConfig(true), cliUnattendedProfile: "full" } as UserConfig;
    useConfigStore.setState({ config: full, saving: false } as never);
    render(<FileScopeSection onError={vi.fn()} />);
    expect(screen.getByText(CLI_LOOSER_WARNING)).toBeTruthy();
  });
});
