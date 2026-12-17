import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { PLUGIN_ORIGIN_SURFACE } from "../../entities/chat/pluginOrigin";
import {
  pluginWindowRelayHandler,
  type PluginWindowRelayContext,
} from "../plugin-window/relay/relayHandlers";
import {
  PLUGIN_SURFACE_KIND,
  defaultPluginSurfaceMethodRouter,
  type PluginSurfaceRequest,
} from "../plugin-workspace/surface";
import {
  PLUGIN_PROFILE_STATUS_MAX_CHARS,
  PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS,
} from "./constants";
import { EMPTY_PLUGIN_SURFACE_CATALOG, mapPluginSurfaceCatalog } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";
import {
  createProfileStatusHandler,
  installProfileStatusHandler,
  sanitizeProfileStatusText,
} from "./profileStatus";
import { pluginRecordFixture } from "./testFixtures";

vi.mock("../../platform/pluginWorkspace", () => ({
  listPluginRecords: vi.fn(async () => []),
}));
vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: { getState: () => ({ values: {}, set: vi.fn() }) },
}));

const OWNER = "com.example.status";

function request(pluginId: string, params: Record<string, unknown>): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: "i",
      nonce: "n",
      request_id: `r-${Math.random()}`,
      method: PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
      params,
    },
    context: {
      pluginId,
      workspaceId: "main",
      instanceId: "i",
      surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
    },
  };
}

beforeEach(() => {
  usePluginSurfaceCatalogStore.getState().applyCatalog(
    mapPluginSurfaceCatalog([
      pluginRecordFixture({
        pluginId: OWNER,
        profileItems: [{ id: "sync", label: "Sync", menu: [] }],
      }),
      pluginRecordFixture({ pluginId: "com.example.plain" }),
    ]),
  );
});

afterEach(() => {
  usePluginSurfaceCatalogStore.setState({
    catalog: EMPTY_PLUGIN_SURFACE_CATALOG,
    statuses: {},
    loaded: false,
  });
});

describe("sanitizeProfileStatusText", () => {
  it("keeps HTML as literal text and folds whitespace to one line", () => {
    expect(sanitizeProfileStatusText("  <b>hi</b>\n\tthere\u202e ")).toBe("<b>hi</b> there");
  });

  it("caps length by code points", () => {
    const long = "😀".repeat(PLUGIN_PROFILE_STATUS_MAX_CHARS + 10);
    expect(Array.from(sanitizeProfileStatusText(long))).toHaveLength(
      PLUGIN_PROFILE_STATUS_MAX_CHARS,
    );
  });
});

describe("profile.set_status handler", () => {
  it("stores sanitized text for the plugin's own declared item", async () => {
    const handler = createProfileStatusHandler();
    await expect(
      handler(request(OWNER, { item_id: "sync", text: "<i>3 new</i>" })),
    ).resolves.toEqual({});
    expect(usePluginSurfaceCatalogStore.getState().statuses[`${OWNER}:sync`]).toBe("<i>3 new</i>");
  });

  it("rejects plugins without profile_items", async () => {
    const handler = createProfileStatusHandler();
    await expect(
      handler(request("com.example.plain", { item_id: "sync", text: "x" })),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
  });

  it("rejects writing another plugin's or an undeclared item", async () => {
    const handler = createProfileStatusHandler();
    await expect(handler(request(OWNER, { item_id: "other", text: "x" }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    expect(usePluginSurfaceCatalogStore.getState().statuses).toEqual({});
  });

  it("rate-limits rapid updates of the same item", async () => {
    let clock = 1_000;
    const handler = createProfileStatusHandler({ now: () => clock });
    await handler(request(OWNER, { item_id: "sync", text: "one" }));
    clock += PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS - 1;
    await expect(handler(request(OWNER, { item_id: "sync", text: "two" }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED,
    });
    clock += 1;
    await handler(request(OWNER, { item_id: "sync", text: "three" }));
    expect(usePluginSurfaceCatalogStore.getState().statuses[`${OWNER}:sync`]).toBe("three");
  });

  it("rejects non-string params", async () => {
    const handler = createProfileStatusHandler();
    await expect(handler(request(OWNER, { item_id: "sync", text: 1 }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("is reachable through the surface router once installed and removed on dispose", async () => {
    const dispose = installProfileStatusHandler();
    await expect(
      defaultPluginSurfaceMethodRouter(request(OWNER, { item_id: "sync", text: "routed" })),
    ).resolves.toEqual({});
    await expect(
      defaultPluginSurfaceMethodRouter(
        request("com.example.plain", { item_id: "sync", text: "x" }),
      ),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED });
    dispose();
    await expect(
      defaultPluginSurfaceMethodRouter(request(OWNER, { item_id: "sync", text: "late" })),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST });
  });

  it("serves window relays by the host-given plugin id and shares the rate limit", async () => {
    const method = PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS;
    let clock = 1_000;
    const dispose = installProfileStatusHandler({ now: () => clock });
    const relay = pluginWindowRelayHandler(method);
    expect(relay).toBeDefined();
    const context: PluginWindowRelayContext = {
      pluginId: OWNER,
      workspaceId: "main",
      instanceId: "window-instance",
      granted: [],
      userActivated: false,
      surfaceKind: PLUGIN_ORIGIN_SURFACE.WINDOW,
    };
    await expect(
      relay?.(method, { item_id: "sync", text: "from window" }, context),
    ).resolves.toEqual({});
    expect(usePluginSurfaceCatalogStore.getState().statuses[`${OWNER}:sync`]).toBe("from window");
    // 窗口与主窗口里的界面共用一份计时。
    await expect(
      defaultPluginSurfaceMethodRouter(request(OWNER, { item_id: "sync", text: "panel" })),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED });
    clock += PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS;
    const plain = { ...context, pluginId: "com.example.plain" };
    await expect(relay?.(method, { item_id: "sync", text: "x" }, plain)).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
    });
    dispose();
    expect(pluginWindowRelayHandler(method)).toBeUndefined();
  });
});
