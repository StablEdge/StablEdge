import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import type { PluginEditorSession } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { useEditorStore } from "../../stores/editorStore";
import { newFileTab } from "../../stores/editorTabs";
import { createPluginEditorBridgeHandler } from "./pluginEditorBridge";
import type { PluginEditorCandidate } from "./pluginEditorCatalog";

const { invokeCmd } = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../platform/invoke", () => ({ invokeCmd, CommandError: { is: () => false } }));
vi.mock("../../platform/pluginIdentity", () => ({
  readPluginHostIdentity: vi.fn(async () => null),
}));

const PATH = "D:/ws/notes.md";
const INSTANCE = "instance-1";

function session(mode: "readonly" | "readwrite"): PluginEditorSession {
  return {
    plugin_id: "com.example.md",
    editor_id: "md",
    workspace_id: "main",
    instance_id: INSTANCE,
    nonce: "nonce-1",
    url: "http://127.0.0.1:1/secure/plugin-ui/t/index.html",
    bridge_version: "1.0",
    title: "Markdown",
    mode,
    document: {
      blob_id: "b".repeat(32),
      src: "/secure/x",
      media_type: "text/plain",
      size_bytes: 3,
      filename: "notes.md",
      created_at: 0,
    },
    display_name: "notes.md",
    expires_at: 0,
  } as unknown as PluginEditorSession;
}

const CANDIDATE = { definition: { capabilities: [] } } as unknown as PluginEditorCandidate;

function handlerFor(mode: "readonly" | "readwrite") {
  return createPluginEditorBridgeHandler({
    session: session(mode),
    candidate: CANDIDATE,
    path: PATH,
    isDark: () => false,
    language: () => "zh-CN",
  });
}

function call(
  handler: ReturnType<typeof handlerFor>,
  method: string,
  params: Record<string, unknown>,
) {
  return handler({
    envelope: {
      protocol_version: "1.0",
      instance_id: INSTANCE,
      nonce: "nonce-1",
      request_id: "request-1",
      method,
      params,
    },
    context: {
      pluginId: "com.example.md",
      workspaceId: "main",
      instanceId: INSTANCE,
      surfaceKind: "editor",
    },
  } as Parameters<typeof handler>[0]);
}

function dirtyOf(): boolean | undefined {
  const tab = useEditorStore.getState().tabs.find((item) => item.id === PATH);
  return tab && "dirty" in tab ? tab.dirty : undefined;
}

beforeEach(() => {
  invokeCmd.mockReset();
  const tab = {
    ...newFileTab(PATH),
    loading: false,
    pluginEditor: { pluginId: "com.example.md", editorId: "md", instanceId: INSTANCE },
  };
  useEditorStore.setState({ tabs: [tab], activeKey: PATH, documentContentByPath: {} });
});

describe("plugin editor bridge save_document", () => {
  it("forwards chunks to plugin_editor_save without any path and clears dirty on save", async () => {
    invokeCmd.mockResolvedValue({ saved: true, size_bytes: 5 });
    const handler = handlerFor("readwrite");
    await call(handler, PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY, { dirty: true });
    expect(dirtyOf()).toBe(true);

    const result = await call(handler, PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT, {
      chunk_base64: "aGVsbG8=",
      last: true,
    });

    expect(result).toEqual({ saved: true, size_bytes: 5 });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.PLUGIN_EDITOR_SAVE, {
      request: { instance_id: INSTANCE, chunk_base64: "aGVsbG8=", last: true },
      scopeToken: expect.anything(),
    });
    expect(JSON.stringify(invokeCmd.mock.calls[0])).not.toContain(PATH);
    expect(dirtyOf()).toBe(false);
  });

  it("ignores a plugin supplied path parameter", async () => {
    invokeCmd.mockResolvedValue({ saved: true, size_bytes: 1 });
    await call(handlerFor("readwrite"), PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT, {
      chunk_base64: "YQ==",
      last: true,
      path: "C:/Windows/system.ini",
    });
    expect(JSON.stringify(invokeCmd.mock.calls[0])).not.toContain("system.ini");
  });

  it("rejects saves and dirty marks from a read-only editor without calling the host", async () => {
    const handler = handlerFor("readonly");
    await expect(
      call(handler, PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT, {
        chunk_base64: "YQ==",
        last: true,
      }),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_EDITOR_WRITE_DENIED });
    await expect(
      call(handler, PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY, { dirty: true }),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_EDITOR_WRITE_DENIED });
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(dirtyOf()).toBe(false);
  });

  it("propagates host write denial and keeps the tab dirty", async () => {
    const denied = Object.assign(new Error("denied"), {
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_EDITOR_WRITE_DENIED,
    });
    invokeCmd.mockRejectedValue(denied);
    const handler = handlerFor("readwrite");
    await call(handler, PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY, { dirty: true });
    await expect(
      call(handler, PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT, {
        chunk_base64: "YQ==",
        last: true,
      }),
    ).rejects.toBe(denied);
    expect(dirtyOf()).toBe(true);
  });

  it("keeps dirty while intermediate chunks are only staged", async () => {
    invokeCmd.mockResolvedValue({ saved: false, size_bytes: 1 });
    const handler = handlerFor("readwrite");
    await call(handler, PLUGIN_WORKSPACE_METHOD.UI_SET_DIRTY, { dirty: true });
    await call(handler, PLUGIN_WORKSPACE_METHOD.EDITOR_SAVE_DOCUMENT, {
      chunk_base64: "YQ==",
      last: false,
    });
    expect(dirtyOf()).toBe(true);
  });
});
