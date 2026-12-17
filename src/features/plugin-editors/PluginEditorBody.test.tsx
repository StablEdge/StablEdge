import { render, screen, waitFor } from "@testing-library/react";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";
import { newFileTab, type FileEditorTab } from "../../stores/editorTabs";
import { PluginEditorBody } from "./PluginEditorBody";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";
import { ensurePluginEditorCandidates, usePluginEditorCandidates } from "./pluginEditorStore";

const PATH = "D:/ws/diagram.drawio";
const SESSION = {
  plugin_id: "com.example.draw",
  editor_id: "drawio",
  workspace_id: "main",
  instance_id: "instance-1",
  nonce: "nonce-1",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  bridge_version: "1.0",
  title: "Draw.io",
  mode: "readonly",
  document: { blob_id: "b1", media_type: "text/plain", byte_size: 3, src: "/secure/x" },
  display_name: "diagram.drawio",
  expires_at: Math.floor(Date.now() / 1000) + 600,
};
const CANDIDATE = {
  pluginId: "com.example.draw",
  editorId: "drawio",
  title: "Draw.io",
  extensions: ["drawio"],
  mode: "readonly",
  definition: { pluginId: "com.example.draw", capabilities: ["ui.workspace"], i18n: null },
} as unknown as PluginEditorCandidate;

const { invokeCmd, closePluginWorkspace } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  closePluginWorkspace: vi.fn(),
}));

vi.mock("../../platform/invoke", () => ({
  invokeCmd,
  isTauriRuntime: () => false,
  CommandError: { is: () => false },
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  closePluginWorkspace,
  listPluginRecords: vi.fn(async () => []),
  getPluginWorkspaceValue: vi.fn(),
  setPluginWorkspaceValue: vi.fn(),
  deletePluginWorkspaceValue: vi.fn(),
  getPluginWorkspaceStorageUsage: vi.fn(),
  listPluginWorkspaceBlobs: vi.fn(),
  resolvePluginWorkspaceBlob: vi.fn(),
  fetchPluginI18nMessages: vi.fn(async () => ({ locale: "zh-CN", messages: {} })),
}));
vi.mock("../../platform/listen", () => ({
  listenPluginLifecycleEvent: vi.fn(async () => () => undefined),
}));
vi.mock("../../platform/pluginIdentity", () => ({
  readPluginHostIdentity: vi.fn(async () => null),
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({ theme: "light" }),
}));

function pluginTab(): FileEditorTab {
  return {
    ...newFileTab(PATH),
    loading: false,
    readOnly: true,
    pluginEditor: { pluginId: "com.example.draw", editorId: "drawio", instanceId: null },
  };
}

async function mount() {
  const view = render(<PluginEditorBody tab={pluginTab()} />);
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    if (!found) throw new Error("editor iframe is not mounted");
    return found;
  });
  const posted: unknown[] = [];
  const contentWindow = { postMessage: (message: unknown) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  await act(async () => {
    frame.dispatchEvent(new Event("load"));
  });
  return { view, frame, posted, contentWindow };
}

async function call(contentWindow: object, posted: unknown[], method: string) {
  const requestId = `req-${method}-${posted.length}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: contentWindow as MessageEventSource,
        data: {
          protocol_version: "1.0",
          instance_id: SESSION.instance_id,
          nonce: SESSION.nonce,
          request_id: requestId,
          method,
          params: {},
        },
      }),
    );
  });
  return await waitFor(() => {
    const reply = posted.find((m) => (m as { request_id?: string }).request_id === requestId);
    if (!reply) throw new Error(`no reply for ${method}`);
    return reply as { ok: boolean; result?: unknown; error?: { code: string } };
  });
}

beforeEach(async () => {
  vi.clearAllMocks();
  invokeCmd.mockResolvedValue(SESSION);
  // 先让首次异步刷新（mock 列表为空）落定，再预置候选，否则刷新会把候选覆盖成空。
  ensurePluginEditorCandidates();
  await new Promise((resolve) => setTimeout(resolve, 0));
  usePluginEditorCandidates.setState({ candidates: [CANDIDATE], loaded: true });
});

describe("PluginEditorBody", () => {
  it("opens a host session for the bound file and loads the plugin entry", async () => {
    const { frame } = await mount();
    expect(invokeCmd).toHaveBeenCalledWith("plugin_editor_open", {
      request: { plugin_id: "com.example.draw", editor_id: "drawio", path: PATH },
    });
    expect(frame.getAttribute("src")).toBe(SESSION.url);
  });

  it("hands the document over as a blob plus display name, never the path", async () => {
    const { posted, contentWindow } = await mount();
    const reply = await call(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.EDITOR_READ_DOCUMENT);
    expect(reply.ok).toBe(true);
    expect(reply.result).toEqual({
      document: SESSION.document,
      display_name: "diagram.drawio",
      mode: "readonly",
    });
    expect(JSON.stringify(reply.result)).not.toContain("D:/ws");
    const ready = await call(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.BRIDGE_READY);
    expect(JSON.stringify(ready.result)).not.toContain("D:/ws");
  });

  it("rejects methods an editor surface does not expose", async () => {
    const { posted, contentWindow } = await mount();
    const reply = await call(contentWindow, posted, PLUGIN_WORKSPACE_METHOD.AGENT_TRIGGER);
    expect(reply.ok).toBe(false);
    expect(reply.error?.code).toBe("PLUGIN_WORKSPACE_PERMISSION_DENIED");
  });

  it("closes the session on unmount", async () => {
    const { view } = await mount();
    view.unmount();
    expect(closePluginWorkspace).toHaveBeenCalledWith("instance-1");
  });

  it("offers the built-in editor when the host refuses to open", async () => {
    invokeCmd.mockRejectedValue(new Error("PLUGIN_EDITOR_UNAVAILABLE"));
    render(<PluginEditorBody tab={pluginTab()} />);
    expect(await screen.findByRole("button")).toBeTruthy();
  });
});
