/**
 * `starter_view.apply` 只有示例卡查看浮层能调：派发层对其余位置统一拒绝，侧栏面板与整页的
 * handler 自己也显式拒绝（不依赖派发层先拦）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginWorkspaceSession } from "../../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../../generated/pluginWorkspaceProtocol";
import { createPluginPageBridgeHandler } from "../../../plugin-pages/pluginPageBridgeHandler";
import type { PluginPageEntry } from "../../../plugin-pages/pluginSurfaceCatalog";
import { createPluginWorkspaceBridgeHandler } from "../../../plugin-workspace/pluginWorkspaceBridgeHandler";
import {
  PLUGIN_SURFACE_KIND,
  type PluginSurfaceHostKind,
} from "../../../plugin-workspace/surface/pluginSurfaceConstants";
import { dispatchPluginSurfaceRequest } from "../../../plugin-workspace/surface/pluginSurfaceDispatch";
import type { PluginSurfaceRequest } from "../../../plugin-workspace/surface/pluginSurfaceTypes";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../../platform/invoke", () => ({ invokeCmd }));

const DENIED = ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;
const PLUGIN = "com.example.demo";
const INSTANCE = "inst";
const APPLY_PARAMS = { user_activated: true, card_id: "outline" };

function applyRequest(surfaceKind: PluginSurfaceHostKind): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: INSTANCE,
      nonce: "nonce",
      request_id: `apply-${surfaceKind}`,
      method: METHOD.STARTER_VIEW_APPLY,
      params: APPLY_PARAMS,
    },
    context: { pluginId: PLUGIN, workspaceId: "main", instanceId: INSTANCE, surfaceKind },
  };
}

const SESSION: PluginWorkspaceSession = {
  plugin_id: PLUGIN,
  workspace_id: "main",
  instance_id: INSTANCE,
  nonce: "nonce",
  placement: "replace_editor",
  title: "Main",
  url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
  expires_at: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("派发层", () => {
  const OTHER_KINDS = Object.values(PLUGIN_SURFACE_KIND).filter(
    (kind) => kind !== PLUGIN_SURFACE_KIND.STARTER_VIEW,
  );

  it.each(OTHER_KINDS)("%s 调 starter_view.apply 被拒绝，handler 不被调用", async (kind) => {
    const handler = vi.fn();
    const router = vi.fn();
    await expect(
      dispatchPluginSurfaceRequest(applyRequest(kind), { handler, router }),
    ).rejects.toMatchObject({ code: DENIED });
    expect(handler).not.toHaveBeenCalled();
    expect(router).not.toHaveBeenCalled();
  });

  it("查看浮层里交给它自己的 handler", async () => {
    const handler = vi.fn().mockResolvedValue({ action: "fill" });
    const request = applyRequest(PLUGIN_SURFACE_KIND.STARTER_VIEW);
    await expect(
      dispatchPluginSurfaceRequest(request, { handler, router: vi.fn() }),
    ).resolves.toEqual({ action: "fill" });
    expect(handler).toHaveBeenCalledWith(request);
  });
});

describe("各位置的 handler 显式拒绝", () => {
  it("整页", async () => {
    const handle = createPluginPageBridgeHandler({
      entry: {
        key: `${PLUGIN}:main`,
        workspace: { pluginId: PLUGIN, capabilities: [], workers: [], workspace: { id: "main" } },
      } as unknown as PluginPageEntry,
      session: SESSION,
      pendingWorkerRequests: new Set(),
      language: () => "zh-CN",
      isDark: () => false,
      filesLabels: () => ({ exportTitle: "", openTitle: "", allowedFilesFilter: "" }),
      onTitle: vi.fn(),
      onClose: vi.fn(),
    });
    await expect(handle(applyRequest(PLUGIN_SURFACE_KIND.PAGE))).rejects.toMatchObject({
      code: DENIED,
    });
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("侧栏面板（不必先找到归属的侧栏块）", async () => {
    const handle = createPluginWorkspaceBridgeHandler({
      pendingWorkerRequests: new Set(),
      pendingCaptures: new Map(),
      language: () => "zh-CN",
      filesLabels: () => ({ exportTitle: "", openTitle: "", allowedFilesFilter: "" }),
    });
    await expect(handle(applyRequest(PLUGIN_SURFACE_KIND.WORKSPACE))).rejects.toMatchObject({
      code: DENIED,
    });
    expect(invokeCmd).not.toHaveBeenCalled();
  });
});
