/**
 * 预览界面组件：会话过期时换成提示与「重新预览」按钮；Agent 事件只认本次预览的实例 id，
 * 卸载（含 StrictMode 的二次挂载）后都已退订。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession, StudioPreviewSession } from "../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import { emitPluginWorkspaceAgentEvent } from "../plugin-workspace/pluginWorkspaceEvents";
import { studioPreviewAgentEventSubscriberCount } from "./studioPreviewAgentEvents";
import { STUDIO_PREVIEW_PLUGIN_ID } from "./studioPreviewConstants";
import { StudioPreviewSurface } from "./StudioPreviewSurface";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  isTauriRuntime: () => false,
}));

const INSTANCE = "preview-instance";
const NONCE = "preview-nonce";
const EXPIRED_TITLE = "plugins.creator.studioPreviewExpiredTitle";

const SESSION: PluginWorkspaceSession = {
  plugin_id: STUDIO_PREVIEW_PLUGIN_ID,
  workspace_id: "main",
  instance_id: INSTANCE,
  nonce: NONCE,
  placement: "replace_editor",
  title: "Preview",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token-preview/index.html",
  expires_at: 0,
};

const PREVIEW: StudioPreviewSession = {
  epoch: "epoch-1",
  grant_id: "grant-1",
  plugin_id: "com.example.preview",
  version: "0.2.0",
  package_path: "D:/work/preview/plugin.seplugin",
  epoch_root: "D:/work/preview/epoch-1",
  started_at: 0,
  dev_installed: false,
  dev_install_path: null,
  workspace_session: SESSION,
  granted_capabilities: ["ui.workspace", "storage.kv", "agent.events"],
};

async function renderSurface() {
  const onRestart = vi.fn();
  const view = render(
    <StrictMode>
      <StudioPreviewSurface
        preview={PREVIEW}
        session={SESSION}
        localModeWorkers={[]}
        onRestart={onRestart}
        onAgentTriggered={vi.fn()}
      />
    </StrictMode>,
  );
  const frame = await waitFor(() => {
    const found = view.container.querySelector<HTMLIFrameElement>(
      `iframe[data-plugin-surface-instance="${INSTANCE}"]`,
    );
    if (!found) throw new Error("preview iframe is not mounted");
    return found;
  });
  const posted: Array<Record<string, unknown>> = [];
  const contentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  return { view, posted, contentWindow, onRestart };
}

let sequence = 0;
async function send(source: object, method: string, params: Record<string, unknown>) {
  sequence += 1;
  const requestId = `request-${sequence}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source as MessageEventSource,
        data: {
          protocol_version: PLUGIN_WORKSPACE_PROTOCOL_VERSION,
          instance_id: INSTANCE,
          nonce: NONCE,
          request_id: requestId,
          method,
          params,
        },
      }),
    );
  });
  return requestId;
}

beforeEach(() => {
  invokeCmd.mockReset();
});

describe("预览会话过期", () => {
  it("宿主回 SESSION_EXPIRED 时换成过期提示，点重新预览回调面板", async () => {
    invokeCmd.mockRejectedValue({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_SESSION_EXPIRED,
      message: "expired",
      retryable: false,
    });
    const { contentWindow, onRestart } = await renderSurface();

    await send(contentWindow, PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" });

    await waitFor(() => expect(screen.getByText(EXPIRED_TITLE)).toBeInTheDocument());
    expect(screen.getByText("plugins.creator.studioPreviewExpiredHint")).toBeInTheDocument();
    fireEvent.click(screen.getByText("plugins.creator.studioPreviewRestart"));
    expect(onRestart).toHaveBeenCalledOnce();
  });

  it("其他错误（如 Worker 登记不对）只回给插件，不显示过期提示", async () => {
    invokeCmd.mockRejectedValue({ code: "PLUGIN_WORKER_BINDING_INVALID", message: "x" });
    const { contentWindow, posted } = await renderSurface();

    const id = await send(contentWindow, PLUGIN_WORKSPACE_METHOD.STORAGE_GET, { key: "k" });

    await waitFor(() => expect(posted.some((message) => message.request_id === id)).toBe(true));
    expect(screen.queryByText(EXPIRED_TITLE)).not.toBeInTheDocument();
  });
});

describe("预览的 Agent 事件", () => {
  it("只转发本次预览实例的事件，抓图请求丢掉；卸载后退订", async () => {
    const { posted, view } = await renderSurface();
    expect(studioPreviewAgentEventSubscriberCount()).toBe(1);
    const base = { pluginId: STUDIO_PREVIEW_PLUGIN_ID, workspaceId: SESSION.workspace_id };

    act(() => {
      emitPluginWorkspaceAgentEvent({ ...base, instanceId: "other", event: "x", payload: 1 });
      emitPluginWorkspaceAgentEvent({ ...base, event: "no-instance", payload: 1 });
      emitPluginWorkspaceAgentEvent({
        ...base,
        instanceId: INSTANCE,
        event: PLUGIN_WORKSPACE_EVENT.HOST_CAPTURE_REQUESTED,
        payload: {},
      });
      emitPluginWorkspaceAgentEvent({ ...base, instanceId: INSTANCE, event: "tick", payload: 2 });
    });

    const custom = posted.filter(
      (message) => message.event === PLUGIN_WORKSPACE_EVENT.AGENT_CUSTOM,
    );
    expect(custom).toEqual([expect.objectContaining({ payload: { event: "tick", payload: 2 } })]);
    expect(
      posted.some((message) => message.event === PLUGIN_WORKSPACE_EVENT.HOST_CAPTURE_REQUESTED),
    ).toBe(false);
    view.unmount();
    expect(studioPreviewAgentEventSubscriberCount()).toBe(0);
  });
});
