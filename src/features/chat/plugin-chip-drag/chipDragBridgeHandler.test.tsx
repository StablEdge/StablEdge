/**
 * 桥方法 `chat.chip_drag` 的核实规则：start 要浏览器核实过的手势、chip 要已声明；
 * move / end / cancel 不看手势，只核对会话（同一实例、同一 drag_id、没过期、没被取消）。
 * 坐标按 iframe 位置换算成主窗口视口坐标。会话用真实实现。
 */
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import {
  LOCAL_FILE_DROPZONE_ATTR,
  registerChatDropTarget,
  type ChatDropTarget,
} from "../../../platform/chatDropTargets";
import { DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS } from "../../plugin-workspace/bridgeConstants";
import type { PluginSurfaceContext } from "../../plugin-workspace/surface";
import { createChipDragBridgeHandler, type ChipDragBridgeDeps } from "./chipDragBridgeHandler";
import { PLUGIN_CHIP_DRAG_MAX_MS } from "./constants";
import type { PluginChatChipDecl } from "./pluginChipPort";

const FRAME_RECT = { left: 100, top: 40 };
const FRAME_BORDER = 2;
const IN_FRAME = { x: 30, y: 25 };
/** iframe 内 (30,25) → 视口 (132,67)。 */
const IN_VIEWPORT = {
  x: FRAME_RECT.left + FRAME_BORDER + IN_FRAME.x,
  y: FRAME_RECT.top + FRAME_BORDER + IN_FRAME.y,
};
const SLOW_DRAG_MS = 6_000;
const DECL: PluginChatChipDecl = {
  chipId: "card",
  title: "示例卡",
  description: null,
  iconDataUrl: null,
  publisher: null,
  open: { kind: "none", id: null },
  pluginId: "dev.demo",
  pluginName: "演示插件",
  verified: true,
};
const CONTEXT: PluginSurfaceContext = {
  pluginId: DECL.pluginId,
  workspaceId: "main",
  instanceId: "instance-a",
  surfaceKind: "workspace",
};
const OTHER_SURFACE: PluginSurfaceContext = { ...CONTEXT, instanceId: "instance-b" };
const originalElementFromPoint = document.elementFromPoint;

let onDropPluginChip: Mock<NonNullable<ChatDropTarget["onDropPluginChip"]>>;
let unregister: () => void;
let sequence = 0;

function makeFrame(): HTMLIFrameElement {
  const frame = document.createElement("iframe");
  frame.getBoundingClientRect = () => ({ ...FRAME_RECT }) as DOMRect;
  Object.defineProperty(frame, "clientLeft", { value: FRAME_BORDER });
  Object.defineProperty(frame, "clientTop", { value: FRAME_BORDER });
  document.body.append(frame);
  return frame;
}

function deps(overrides: Partial<ChipDragBridgeDeps> = {}): ChipDragBridgeDeps {
  const frame = makeFrame();
  return {
    findDecl: vi.fn(async () => DECL),
    frameOf: (instanceId) => (instanceId === CONTEXT.instanceId ? frame : null),
    isSurfaceLive: () => true,
    ...overrides,
  };
}

function call(
  handler: ReturnType<typeof createChipDragBridgeHandler>,
  params: Record<string, unknown>,
  context: PluginSurfaceContext = CONTEXT,
) {
  sequence += 1;
  return handler({
    envelope: {
      protocol_version: "1.0",
      instance_id: context.instanceId,
      nonce: "nonce",
      request_id: `request-${sequence}`,
      method: PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG,
      params,
    },
    context,
  });
}

function startParams(dragId: string, extra: Record<string, unknown> = {}) {
  return {
    phase: "start",
    drag_id: dragId,
    chip: DECL.chipId,
    ...IN_FRAME,
    user_activated: true,
    ...extra,
  };
}

beforeEach(() => {
  const zone = document.createElement("div");
  zone.setAttribute(LOCAL_FILE_DROPZONE_ATTR, "");
  const elsewhere = document.createElement("div");
  document.body.append(zone, elsewhere);
  document.elementFromPoint = vi.fn((x: number) => (x === IN_VIEWPORT.x ? zone : elsewhere));
  onDropPluginChip = vi.fn<NonNullable<ChatDropTarget["onDropPluginChip"]>>(() => true);
  unregister = registerChatDropTarget({ onDrop: vi.fn(), setActive: vi.fn(), onDropPluginChip });
});

afterEach(() => {
  unregister();
  vi.useRealTimers();
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

describe("chat.chip_drag：start 的核实", () => {
  it("会话总时长短于 bridge 默认时限，start 的回包不会被 bridge 超时截断", () => {
    expect(PLUGIN_CHIP_DRAG_MAX_MS).toBeLessThan(DEFAULT_PLUGIN_BRIDGE_TIMEOUT_MS);
  });

  it("没有浏览器核实过的手势：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    await expect(call(handler, startParams("d1", { user_activated: false }))).rejects.toMatchObject(
      {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
      },
    );
  });

  it("chip 未声明：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps({ findDecl: async () => null }));
    await expect(call(handler, startParams("d1"))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED,
    });
  });

  it("不在主窗口（找不到 iframe）：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    await expect(call(handler, startParams("d1"), OTHER_SURFACE)).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });

  it("参数形状不对：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    await expect(call(handler, startParams("d1", { files: "a.txt" }))).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
    await expect(call(handler, { phase: "jump", drag_id: "d1" })).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
    });
  });
});

describe("chat.chip_drag：会话核对", () => {
  it("iframe 内坐标换算成视口坐标；end 不带手势也照常放入，start 回包 inserted=true", async () => {
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1", { label: "第 3 页", files: ["a.png"] }));
    await expect(call(handler, { phase: "move", drag_id: "d1", ...IN_FRAME })).resolves.toEqual({});
    await expect(call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME })).resolves.toEqual({
      inserted: true,
    });
    await expect(started).resolves.toEqual({ inserted: true });
    expect(onDropPluginChip).toHaveBeenCalledWith(
      {
        pluginId: DECL.pluginId,
        chipId: DECL.chipId,
        overrides: { label: "第 3 页", files: ["a.png"] },
      },
      IN_VIEWPORT,
    );
  });

  it("start 还在查声明时就到的 move / end 不会被误判失效", async () => {
    let releaseDecl: (decl: PluginChatChipDecl) => void = () => {};
    const slowDecl = new Promise<PluginChatChipDecl>((resolve) => {
      releaseDecl = resolve;
    });
    const handler = createChipDragBridgeHandler(deps({ findDecl: () => slowDecl }));
    const started = call(handler, startParams("d1"));
    const ended = call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME });
    releaseDecl(DECL);
    await expect(ended).resolves.toEqual({ inserted: true });
    await expect(started).resolves.toEqual({ inserted: true });
  });

  it("drag_id 不匹配：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1"));
    await expect(call(handler, { phase: "end", drag_id: "d2", ...IN_FRAME })).rejects.toMatchObject(
      {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE,
      },
    );
    await call(handler, { phase: "cancel", drag_id: "d1" });
    await expect(started).resolves.toEqual({ inserted: false });
  });

  it("别的界面实例用同一个 drag_id：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1"));
    await expect(
      call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME }, OTHER_SURFACE),
    ).rejects.toMatchObject({ code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE });
    await call(handler, { phase: "cancel", drag_id: "d1" });
    await started;
  });

  it("过期后的 end：拒绝，start 回包 inserted=false", async () => {
    vi.useFakeTimers();
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1"));
    await vi.advanceTimersByTimeAsync(PLUGIN_CHIP_DRAG_MAX_MS);
    await expect(started).resolves.toEqual({ inserted: false });
    await expect(call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME })).rejects.toMatchObject(
      {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE,
      },
    );
    expect(onDropPluginChip).not.toHaveBeenCalled();
  });

  it("拖 5 秒以上（瞬时激活已失效）：end 照常成功", async () => {
    vi.useFakeTimers();
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1"));
    await vi.advanceTimersByTimeAsync(SLOW_DRAG_MS);
    await expect(
      call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME, user_activated: false }),
    ).resolves.toEqual({ inserted: true });
    await expect(started).resolves.toEqual({ inserted: true });
  });

  it("cancel 之后的 end：拒绝", async () => {
    const handler = createChipDragBridgeHandler(deps());
    const started = call(handler, startParams("d1"));
    await call(handler, { phase: "move", drag_id: "d1", ...IN_FRAME });
    await expect(call(handler, { phase: "cancel", drag_id: "d1" })).resolves.toEqual({});
    await expect(started).resolves.toEqual({ inserted: false });
    await expect(call(handler, { phase: "end", drag_id: "d1", ...IN_FRAME })).rejects.toMatchObject(
      {
        code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE,
      },
    );
  });

  it("同一界面开新拖拽：旧的 start 回包 inserted=false，旧 drag_id 失效", async () => {
    const handler = createChipDragBridgeHandler(deps());
    const first = call(handler, startParams("d1"));
    const second = call(handler, startParams("d2"));
    await expect(first).resolves.toEqual({ inserted: false });
    await expect(
      call(handler, { phase: "move", drag_id: "d1", ...IN_FRAME }),
    ).rejects.toMatchObject({
      code: PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE,
    });
    await call(handler, { phase: "end", drag_id: "d2", ...IN_FRAME });
    await expect(second).resolves.toEqual({ inserted: true });
  });
});
