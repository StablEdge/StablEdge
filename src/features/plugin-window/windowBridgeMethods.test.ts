import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import {
  PLUGIN_SURFACE_KIND,
  PLUGIN_SURFACE_ROUTED_METHODS,
  defaultPluginSurfaceMethodRouter,
  hasPluginSurfaceMethodHandler,
  type PluginSurfaceHostKind,
  type PluginSurfaceRequest,
} from "../plugin-workspace/surface";
import { registerPluginSurface } from "../plugin-workspace/surface/pluginSurfaceRegistry";
import { pluginWindowBridgeEvent, broadcastPluginWindowChange } from "./pluginWindowEvents";
import { capabilitiesFixture } from "./testFixtures";
import {
  createWindowBridgeMethodHandlers,
  installWindowBridgeMethods,
} from "./windowBridgeMethods";

const mocks = vi.hoisted(() => ({
  open: vi.fn(async () => ({ window_handle: "h-1", reused: false })),
  close: vi.fn(async () => undefined),
  focus: vi.fn(async () => undefined),
  setTitle: vi.fn(async (tail: string) => `Demo · ${tail}`),
  setLayout: vi.fn(async () => ({ size: { width: 200, height: 120 } })),
  drag: vi.fn(async () => undefined),
  setPosition: vi.fn(async () => undefined),
  displays: vi.fn(async () => [{ index: 0, width: 1920, height: 1040, primary: true }]),
}));

vi.mock("../../platform/pluginWindows", () => ({
  openPluginWindow: mocks.open,
  closePluginWindow: mocks.close,
  focusPluginWindow: mocks.focus,
  setPluginWindowTitle: mocks.setTitle,
  setPluginWindowLayout: mocks.setLayout,
  startCurrentWindowDragging: mocks.drag,
  setPluginWindowPosition: mocks.setPosition,
  listPluginWindowDisplays: mocks.displays,
}));

const PLUGIN = "com.example.window";
const ERR = PLUGIN_WORKSPACE_ERROR;
const M = PLUGIN_WORKSPACE_METHOD;

function request(
  method: string,
  params: Record<string, unknown>,
  surfaceKind: PluginSurfaceHostKind = PLUGIN_SURFACE_KIND.WORKSPACE,
): PluginSurfaceRequest {
  return {
    envelope: {
      protocol_version: "1.0",
      instance_id: "i-1",
      nonce: "n",
      request_id: `r-${Math.random()}`,
      method,
      params,
    },
    context: { pluginId: PLUGIN, workspaceId: "main", instanceId: "i-1", surfaceKind },
  };
}

function call(method: string, params: Record<string, unknown>, kind?: PluginSurfaceHostKind) {
  const handlers = createWindowBridgeMethodHandlers({
    capabilities: () => capabilitiesFixture({ position: true }),
  });
  const handler = handlers.get(method);
  if (!handler) throw new Error(`no handler for ${method}`);
  return handler(request(method, params, kind));
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockClear();
});

describe("window.* bridge methods", () => {
  it("registers a handler for every routed window.* method", () => {
    const handlers = createWindowBridgeMethodHandlers(null);
    const routedWindow = [...PLUGIN_SURFACE_ROUTED_METHODS].filter((m) => m.startsWith("window."));
    expect([...handlers.keys()].sort()).toEqual(routedWindow.sort());
  });

  it("open requires user activation and forwards the panel instance", async () => {
    await expect(call(M.WINDOW_OPEN, { window_id: "float" })).rejects.toMatchObject({
      code: ERR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    expect(mocks.open).not.toHaveBeenCalled();
    await expect(
      call(M.WINDOW_OPEN, { window_id: "float", user_activated: true }),
    ).resolves.toEqual({ window_handle: "h-1" });
    expect(mocks.open).toHaveBeenCalledWith({
      plugin_id: PLUGIN,
      window_id: "float",
      user_activated: true,
      instance_id: "i-1",
    });
  });

  it("open from inside a window omits instance_id", async () => {
    await call(
      M.WINDOW_OPEN,
      { window_id: "float", user_activated: true },
      PLUGIN_SURFACE_KIND.WINDOW,
    );
    expect(mocks.open).toHaveBeenCalledWith({
      plugin_id: PLUGIN,
      window_id: "float",
      user_activated: true,
    });
  });

  it("close without a handle is only valid inside a window", async () => {
    await expect(call(M.WINDOW_CLOSE, {})).rejects.toMatchObject({
      code: ERR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
    await call(M.WINDOW_CLOSE, {}, PLUGIN_SURFACE_KIND.WINDOW);
    expect(mocks.close).toHaveBeenCalledWith({});
    await call(M.WINDOW_CLOSE, { window_handle: "h-1" });
    expect(mocks.close).toHaveBeenLastCalledWith({ window_handle: "h-1", instance_id: "i-1" });
  });

  it("focus requires user activation", async () => {
    await expect(call(M.WINDOW_FOCUS, { window_handle: "h-1" })).rejects.toMatchObject({
      code: ERR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
    });
    await call(M.WINDOW_FOCUS, { window_handle: "h-1", user_activated: true });
    expect(mocks.focus).toHaveBeenCalledWith({
      window_handle: "h-1",
      user_activated: true,
      instance_id: "i-1",
    });
  });

  it.each([
    [M.WINDOW_SET_TITLE, { title: "x" }],
    [M.WINDOW_SET_LAYOUT, { layout_id: "compact" }],
    [M.WINDOW_START_DRAG, {}],
    [M.WINDOW_CAPABILITIES, {}],
    [M.WINDOW_SET_POSITION, { x: 0, y: 0, display: 0 }],
    [M.WINDOW_DISPLAYS, {}],
  ])("%s is denied outside a window surface", async (method, params) => {
    await expect(call(method, params)).rejects.toMatchObject({
      code: ERR.PLUGIN_WINDOW_PERMISSION_DENIED,
    });
  });

  it("window-only methods work inside a window", async () => {
    const W = PLUGIN_SURFACE_KIND.WINDOW;
    await call(M.WINDOW_SET_TITLE, { title: "Notes" }, W);
    expect(mocks.setTitle).toHaveBeenCalledWith("Notes");
    await expect(call(M.WINDOW_SET_LAYOUT, { layout_id: "compact" }, W)).resolves.toEqual({
      size: { width: 200, height: 120 },
    });
    await call(M.WINDOW_START_DRAG, {}, W);
    expect(mocks.drag).toHaveBeenCalledTimes(1);
    const caps = (await call(M.WINDOW_CAPABILITIES, {}, W)) as { layouts: string[] };
    expect(caps.layouts).toEqual(["compact"]);
    await call(M.WINDOW_SET_POSITION, { x: 10, y: -4, display: 0, user_activated: true }, W);
    expect(mocks.setPosition).toHaveBeenCalledWith({
      x: 10,
      y: -4,
      display: 0,
      user_activated: true,
    });
    await expect(
      call(M.WINDOW_SET_POSITION, { x: 1.5, y: 0, display: 0 }, W),
    ).rejects.toMatchObject({ code: ERR.PLUGIN_WORKSPACE_INVALID_REQUEST });
  });

  it("set_position is denied when ui.window.position is not granted", async () => {
    const handlers = createWindowBridgeMethodHandlers({
      capabilities: () => capabilitiesFixture(),
    });
    const handler = handlers.get(M.WINDOW_DISPLAYS);
    await expect(
      handler?.(request(M.WINDOW_DISPLAYS, {}, PLUGIN_SURFACE_KIND.WINDOW)),
    ).rejects.toMatchObject({ code: ERR.PLUGIN_WINDOW_PERMISSION_DENIED });
    expect(mocks.displays).not.toHaveBeenCalled();
  });

  it("install registers on the default router and dispose removes everything", async () => {
    const dispose = installWindowBridgeMethods(null);
    expect(hasPluginSurfaceMethodHandler(M.WINDOW_OPEN)).toBe(true);
    await expect(
      defaultPluginSurfaceMethodRouter(
        request(M.WINDOW_OPEN, { window_id: "float", user_activated: true }),
      ),
    ).resolves.toEqual({ window_handle: "h-1" });
    dispose();
    expect(hasPluginSurfaceMethodHandler(M.WINDOW_OPEN)).toBe(false);
  });
});

describe("plugin_window_changed → bridge events", () => {
  const base = { handle: "h-1", plugin_id: PLUGIN, window_id: "float" } as const;

  it("maps every state", () => {
    expect(pluginWindowBridgeEvent({ ...base, state: "opened" })).toEqual({
      event: PLUGIN_WORKSPACE_EVENT.WINDOW_OPENED,
      payload: { window_id: "float", window_handle: "h-1" },
    });
    expect(pluginWindowBridgeEvent({ ...base, state: "closed", reason: "user" })).toEqual({
      event: PLUGIN_WORKSPACE_EVENT.WINDOW_CLOSED,
      payload: { window_id: "float", window_handle: "h-1", reason: "user" },
    });
    expect(pluginWindowBridgeEvent({ ...base, state: "blurred" })?.payload).toEqual({
      window_handle: "h-1",
      focused: false,
    });
  });

  describe("broadcast", () => {
    const postEvent = vi.fn();
    const otherPost = vi.fn();
    let offs: Array<() => void> = [];
    beforeEach(() => {
      offs = [
        registerPluginSurface(
          {
            pluginId: PLUGIN,
            workspaceId: "main",
            instanceId: "a",
            surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
          },
          "n",
          { postEvent },
        ),
        registerPluginSurface(
          {
            pluginId: "com.example.other",
            workspaceId: "main",
            instanceId: "b",
            surfaceKind: PLUGIN_SURFACE_KIND.WORKSPACE,
          },
          "n",
          { postEvent: otherPost },
        ),
      ];
    });
    afterEach(() => offs.forEach((off) => off()));

    it("only reaches surfaces of the same plugin", () => {
      expect(broadcastPluginWindowChange({ ...base, state: "focused" })).toBe(1);
      expect(postEvent).toHaveBeenCalledWith(PLUGIN_WORKSPACE_EVENT.WINDOW_FOCUS_CHANGED, {
        window_handle: "h-1",
        focused: true,
      });
      expect(otherPost).not.toHaveBeenCalled();
    });
  });
});
