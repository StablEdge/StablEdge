/**
 * 预览启动只能由用户点击触发（宿主 SURFACE_ONLY_COMMANDS 与 check-studio-preview-callsites
 * 的前提）。本文件钉住启动次数与预览前的本电脑模式勾选框。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioPreviewSession, StudioValidationReport } from "../../generated/commands";
import { useConfigStore } from "../../stores/configStore";
import type { UserConfig } from "../../stores/configStore";
import { PluginStudioPanel } from "./PluginStudioPanel";
import { startStudioPreview, validateStudioProject } from "./studioApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  isTauriRuntime: () => false,
}));
vi.mock("../../platform/dialog", () => ({
  pickDirectoryPath: vi.fn(() => Promise.resolve(null)),
  pickSaveFilePath: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("./studioApi", () => ({
  getStudioPreview: vi.fn(() => Promise.resolve(null)),
  installStudioPreviewDev: vi.fn(),
  packStudioProject: vi.fn(),
  startStudioPreview: vi.fn(),
  stopStudioPreview: vi.fn(),
  validateStudioProject: vi.fn(),
}));

const PROJECT_ROOT = "D:/work/preview";
const START_LABEL = "plugins.creator.studioPreviewStart";
const CONFIRM_LABEL = "plugins.creator.studioLocalModeConfirm";
const CANCEL_LABEL = "plugins.creator.studioLocalModeCancel";
const LOCAL_A = "local-a";
const LOCAL_B = "local-b";
const LOCAL_C = "local-c";

function config(): UserConfig {
  return { pluginStudioEnabled: true, setupCompleted: true } as UserConfig;
}

function report(localModeWorkers: string[]): StudioValidationReport {
  return {
    valid: true,
    plugin_id: "com.example.preview",
    version: "0.1.0",
    issues: [],
    local_mode_workers: localModeWorkers,
  };
}

function session(): StudioPreviewSession {
  return {
    epoch: "epoch-1",
    grant_id: "grant-1",
    plugin_id: "__studio-preview",
    version: "0.1.0",
    package_path: `${PROJECT_ROOT}/plugin.seplugin`,
    epoch_root: `${PROJECT_ROOT}/epoch-1`,
    started_at: 0,
    dev_installed: false,
    dev_install_path: null,
    workspace_session: null,
  };
}

async function renderPanel() {
  useConfigStore.setState({ config: config(), saveConfig: vi.fn() } as never);
  const view = render(<PluginStudioPanel />);
  await waitFor(() => expect(screen.getByText(PROJECT_ROOT)).toBeInTheDocument());
  return view;
}

function checkbox(workerId: string): HTMLInputElement {
  return screen.getByLabelText(workerId) as HTMLInputElement;
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue({ project_root: PROJECT_ROOT });
  vi.mocked(startStudioPreview).mockReset();
  vi.mocked(startStudioPreview).mockResolvedValue(session());
  vi.mocked(validateStudioProject).mockReset();
  vi.mocked(validateStudioProject).mockResolvedValue(report([]));
});

describe("预览启动只由点击触发", () => {
  it("挂载、重渲染、配置变化都不启动预览", async () => {
    const view = await renderPanel();
    view.rerender(<PluginStudioPanel />);
    useConfigStore.setState({ config: { ...config(), outputRetentionDays: 7 } } as never);
    view.rerender(<PluginStudioPanel />);

    await waitFor(() => expect(screen.getByText(START_LABEL)).toBeInTheDocument());
    expect(startStudioPreview).not.toHaveBeenCalled();
    expect(validateStudioProject).not.toHaveBeenCalled();
  });

  it("没有本电脑模式 Worker 时点一次只启动一次，传空列表，不弹勾选框", async () => {
    await renderPanel();

    fireEvent.click(screen.getByText(START_LABEL));

    await waitFor(() => expect(startStudioPreview).toHaveBeenCalledOnce());
    expect(startStudioPreview).toHaveBeenCalledWith([]);
    expect(screen.queryByText(CONFIRM_LABEL)).not.toBeInTheDocument();
  });
});

describe("预览前的本电脑模式勾选框", () => {
  beforeEach(() => {
    vi.mocked(validateStudioProject).mockResolvedValue(report([LOCAL_A, LOCAL_B, LOCAL_C]));
  });

  it("逐个列出 Worker，默认全不勾；点取消不启动", async () => {
    await renderPanel();

    fireEvent.click(screen.getByText(START_LABEL));
    await waitFor(() => expect(screen.getByText(CONFIRM_LABEL)).toBeInTheDocument());
    for (const workerId of [LOCAL_A, LOCAL_B, LOCAL_C]) {
      expect(checkbox(workerId).checked).toBe(false);
    }

    fireEvent.click(screen.getByText(CANCEL_LABEL));

    await waitFor(() => expect(screen.queryByText(CONFIRM_LABEL)).not.toBeInTheDocument());
    expect(startStudioPreview).not.toHaveBeenCalled();
  });

  it("点开始预览只启动一次，只传勾选的 Worker", async () => {
    await renderPanel();

    fireEvent.click(screen.getByText(START_LABEL));
    await waitFor(() => expect(screen.getByText(CONFIRM_LABEL)).toBeInTheDocument());
    fireEvent.click(checkbox(LOCAL_A));
    fireEvent.click(checkbox(LOCAL_C));
    fireEvent.click(screen.getByText(CONFIRM_LABEL));

    await waitFor(() => expect(startStudioPreview).toHaveBeenCalledOnce());
    expect(startStudioPreview).toHaveBeenCalledWith([LOCAL_A, LOCAL_C]);
  });

  it("一个都不勾也能开始预览", async () => {
    await renderPanel();

    fireEvent.click(screen.getByText(START_LABEL));
    await waitFor(() => expect(screen.getByText(CONFIRM_LABEL)).toBeInTheDocument());
    fireEvent.click(screen.getByText(CONFIRM_LABEL));

    await waitFor(() => expect(startStudioPreview).toHaveBeenCalledOnce());
    expect(startStudioPreview).toHaveBeenCalledWith([]);
  });

  it("第二次打开时上次的勾选已重置", async () => {
    await renderPanel();

    fireEvent.click(screen.getByText(START_LABEL));
    await waitFor(() => expect(screen.getByText(CONFIRM_LABEL)).toBeInTheDocument());
    fireEvent.click(checkbox(LOCAL_B));
    expect(checkbox(LOCAL_B).checked).toBe(true);
    fireEvent.click(screen.getByText(CANCEL_LABEL));
    await waitFor(() => expect(screen.queryByText(CONFIRM_LABEL)).not.toBeInTheDocument());

    fireEvent.click(screen.getByText(START_LABEL));
    await waitFor(() => expect(screen.getByText(CONFIRM_LABEL)).toBeInTheDocument());

    expect(checkbox(LOCAL_B).checked).toBe(false);
    expect(startStudioPreview).not.toHaveBeenCalled();
  });
});
