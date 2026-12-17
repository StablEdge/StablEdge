/**
 * 「插件创建模式」是一次安全授权的唯一入口，行为必须锁住。
 *
 * 背景：它此前是"高级"区里的一个复选框，勾上之后还要再点一次"选择并授权项目"，
 * 而让 Agent 参与还得去「设置 > Agent > 产品目录白名单」加目录——三步分散在两个
 * 页面且互不指向。现在一个按钮进入模式，退出则收回全部授权。
 *
 * 进入模式**不得**弹目录选择框：建插件目录、写 plugin.json 与源文件是 Agent 的活
 * （内置 plugin-creator skill + `plugin_pack`，源码可在任意普通目录、本机 Publisher
 * 签名），面板不代替用户做这件事。目录选择框只保留给"打开已有项目"。
 */
import { render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginStudioPanel } from "./PluginStudioPanel";
import type { StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import { CMD } from "../../platform/commands";
import { useConfigStore } from "../../stores/configStore";
import type { UserConfig } from "../../stores/configStore";
import {
  PLUGIN_SURFACE_KIND,
  PLUGIN_SURFACE_SANDBOX,
  broadcastPluginSurfaceEvent,
} from "../plugin-workspace/surface";
import { getStudioPreview, startStudioPreview, validateStudioProject } from "./studioApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const pickDirectoryPath = vi.fn<() => Promise<string | null>>();
const pickSaveFilePath = vi.fn<() => Promise<string | null>>();
const invokeCmd = vi.fn();

vi.mock("../../platform/dialog", () => ({
  pickDirectoryPath: () => pickDirectoryPath(),
  pickSaveFilePath: () => pickSaveFilePath(),
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  isTauriRuntime: () => false,
}));
vi.mock("./studioApi", () => ({
  listStudioFiles: vi.fn(() => Promise.resolve([])),
  getStudioPreview: vi.fn(() => Promise.resolve(null)),
  installStudioPreviewDev: vi.fn(),
  packStudioProject: vi.fn(),
  readStudioFile: vi.fn(),
  startStudioPreview: vi.fn(),
  stopStudioPreview: vi.fn(),
  validateStudioProject: vi.fn(),
  writeStudioFile: vi.fn(),
}));

function baseConfig(pluginStudioEnabled: boolean): UserConfig {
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
    pluginStudioEnabled,
    agentReadsUserTerminalLogs: true,
    pluginBlobItemLimitBytes: 64 * 1024 * 1024,
    pluginBlobTotalLimitBytes: 512 * 1024 * 1024,
  } as UserConfig;
}

function stubStore(pluginStudioEnabled: boolean) {
  const saveConfig = vi.fn((_next: UserConfig) => Promise.resolve());
  useConfigStore.setState({
    config: baseConfig(pluginStudioEnabled),
    saveConfig,
  } as never);
  return saveConfig;
}

beforeEach(() => {
  pickDirectoryPath.mockReset();
  pickDirectoryPath.mockResolvedValue(null);
  pickSaveFilePath.mockReset();
  pickSaveFilePath.mockResolvedValue(null);
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
});

describe("插件创建模式", () => {
  it("未开启时只露出一个进入按钮，不显示任何授权细节", () => {
    stubStore(false);
    render(<PluginStudioPanel />);

    expect(screen.getByText("plugins.creator.studioEnter")).toBeInTheDocument();
    expect(screen.queryByText("plugins.creator.studioNoGrant")).not.toBeInTheDocument();
    expect(screen.queryByText("plugins.creator.studioOpenExisting")).not.toBeInTheDocument();
  });

  it("进入模式只开配置，不弹目录选择框", async () => {
    const saveConfig = stubStore(false);
    render(<PluginStudioPanel />);

    screen.getByText("plugins.creator.studioEnter").click();

    await waitFor(() => expect(saveConfig).toHaveBeenCalledOnce());
    expect(saveConfig.mock.calls[0][0]).toMatchObject({ pluginStudioEnabled: true });
    expect(pickDirectoryPath).not.toHaveBeenCalled();
  });

  it("打开已有项目仍走目录选择框：Agent 建在哪，宿主无从猜测", async () => {
    stubStore(true);
    pickDirectoryPath.mockResolvedValue("D:/work/cloned-plugin");
    invokeCmd.mockResolvedValue({ project_root: "D:/work/cloned-plugin" });
    render(<PluginStudioPanel />);

    screen.getByText("plugins.creator.studioOpenExisting").click();

    await waitFor(() => expect(pickDirectoryPath).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STUDIO_GRANT_OPEN, {
        projectRoot: "D:/work/cloned-plugin",
      }),
    );
  });

  it("退出模式既关配置也撤销会话授权，不能只关一半", async () => {
    const saveConfig = stubStore(true);
    render(<PluginStudioPanel />);

    screen.getByText("plugins.creator.studioExit").click();

    await waitFor(() => expect(saveConfig).toHaveBeenCalledOnce());
    expect(saveConfig.mock.calls[0][0]).toMatchObject({ pluginStudioEnabled: false });
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_STUDIO_GRANT_REVOKE, {
        scopeToken: expect.anything(),
      }),
    );
  });
});

const PREVIEW_PLUGIN = "com.example.preview";
const PREVIEW_INSTANCE = "preview-instance";
const PREVIEW_NONCE = "preview-nonce";

function previewSession(): StudioPreviewSession {
  return {
    epoch: "epoch-1",
    grant_id: "grant-1",
    plugin_id: PREVIEW_PLUGIN,
    version: "0.1.0",
    package_path: "D:/work/preview/plugin.seplugin",
    epoch_root: "D:/work/preview/epoch-1",
    started_at: 0,
    dev_installed: false,
    dev_install_path: null,
    workspace_session: {
      plugin_id: PREVIEW_PLUGIN,
      workspace_id: "main",
      instance_id: PREVIEW_INSTANCE,
      nonce: PREVIEW_NONCE,
      placement: "replace_editor",
      title: "Preview",
      url: "http://127.0.0.1:17641/secure/plugin-ui/token-preview/index.html",
      expires_at: 0,
    },
  };
}

/** 渲染带预览会话的面板，给预览 iframe 装上假 contentWindow，返回它收到的报文。 */
async function renderPreview() {
  stubStore(true);
  invokeCmd.mockResolvedValue({ project_root: "D:/work/preview" });
  vi.mocked(getStudioPreview).mockResolvedValueOnce(previewSession());
  const view = render(<PluginStudioPanel />);
  const frame = await waitFor(() => {
    const found = view.container.querySelector<HTMLIFrameElement>(
      `iframe[data-plugin-surface-instance="${PREVIEW_INSTANCE}"]`,
    );
    if (!found) throw new Error("preview iframe is not mounted");
    return found;
  });
  const posted: Array<Record<string, unknown>> = [];
  const contentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  return { view, frame, posted, contentWindow };
}

let sequence = 0;
async function send(source: object, method: string, nonce = PREVIEW_NONCE) {
  sequence += 1;
  const requestId = `request-${sequence}-${method}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source as MessageEventSource,
        data: {
          protocol_version: PLUGIN_WORKSPACE_PROTOCOL_VERSION,
          instance_id: PREVIEW_INSTANCE,
          nonce,
          request_id: requestId,
          method,
          params: {},
        },
      }),
    );
  });
  return requestId;
}

async function replyTo(posted: Array<Record<string, unknown>>, requestId: string) {
  return waitFor(() => {
    const reply = posted.find((message) => message.request_id === requestId);
    if (!reply) throw new Error(`no reply for ${requestId}`);
    return reply as { ok: boolean; result?: Record<string, unknown>; error?: { code: string } };
  });
}

describe("工作室预览接入 Bridge", () => {
  it("恢复已有预览时补一次校验拿本电脑模式名单，只校验不启动", async () => {
    vi.mocked(validateStudioProject).mockClear();
    vi.mocked(startStudioPreview).mockClear();

    await renderPreview();

    expect(validateStudioProject).toHaveBeenCalled();
    expect(startStudioPreview).not.toHaveBeenCalled();
  });

  it("预览会话渲染为 WORKSPACE 预设的 sandbox iframe", async () => {
    const { frame } = await renderPreview();

    expect(frame.getAttribute("src")).toBe(previewSession().workspace_session?.url);
    expect(frame.getAttribute("sandbox")).toBe(
      PLUGIN_SURFACE_SANDBOX[PLUGIN_SURFACE_KIND.WORKSPACE],
    );
    expect(frame.getAttribute("title")).toBe("plugins.creator.studioPreviewTitle");
  });

  it("nonce 正确时 bridge.ready 得到成功应答，nonce 不对时不应答", async () => {
    const { posted, contentWindow } = await renderPreview();

    const forged = await send(contentWindow, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY, "forged");
    const ready = await send(contentWindow, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    const reply = await replyTo(posted, ready);

    expect(reply.ok).toBe(true);
    // 会话没带 granted_capabilities（旧宿主）时只回界面本身的能力。
    expect(reply.result).toMatchObject({
      plugin_id: PREVIEW_PLUGIN,
      instance_id: PREVIEW_INSTANCE,
      granted_permissions: ["ui.workspace"],
    });
    expect(posted.some((message) => message.request_id === forged)).toBe(false);
  });

  it("window.* 方法不交给全局 router，回 PERMISSION_DENIED", async () => {
    const { posted, contentWindow } = await renderPreview();

    const id = await send(contentWindow, PLUGIN_WORKSPACE_METHOD.WINDOW_OPEN);
    const reply = await replyTo(posted, id);

    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED);
  });

  it("按真实预览 plugin_id 广播的宿主事件送不到预览 surface", async () => {
    const { posted } = await renderPreview();

    expect(
      broadcastPluginSurfaceEvent(PREVIEW_PLUGIN, PLUGIN_WORKSPACE_EVENT.WINDOW_OPENED, {}),
    ).toBe(0);
    expect(posted).toHaveLength(0);
  });
});
