/**
 * 桥方法 `chat.chip_drag`（主窗口内拖拽，契约第 3 节）：插件面板、插件页、编辑器、顶栏的 iframe
 * 经 SDK `chat.startChipDrag` 发来 start / move / end / cancel，这里核实后转给宿主拖拽会话。
 *
 * 核实规则（与独立窗口分支一致）：
 * - start 必须带浏览器核实过的 `user_activated`（由 `PluginSurfaceHost` 入口改写，插件自报不算数），
 *   chip 必须已声明（`findPluginChipDecl`，null 即 `PLUGIN_CHAT_CHIP_NOT_DECLARED`）。
 * - move / end / cancel 不再看 `user_activated`（瞬时激活只在按下后约 5 秒内有效，拖得慢会带不上），
 *   改为核对会话：同一界面实例、drag_id 一致、由带手势的 start 开起、没过期、没被取消；
 *   否则 `PLUGIN_CHIP_DRAG_NOT_ACTIVE`。
 *
 * 坐标：指针在 iframe 里时，x / y 是插件报的 iframe 内坐标，宿主加上 iframe 的位置换算成主窗口视口
 * 坐标，但无法独立核实它们。接受这个风险的理由：开始必须有用户手势；落点只是输入框里一个看得见、
 * 可删除、不会自动发送的包裹；会话过期或被取消后 end 一律拒绝。指针出了 iframe 后由会话直接读主窗口
 * 的指针事件，那一段坐标可信。
 *
 * start 的回包挂到拖拽结束才给（`{ inserted }`），这样宿主自己结束的拖拽（主窗口松手、Esc、超时、
 * 卸载）也能告诉插件结果。
 */
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import type { ViewportPoint } from "../../../platform/chatDropTargets";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import {
  isPluginSurfaceLive,
  registerPluginSurfaceMethodHandler,
  type PluginSurfaceContext,
  type PluginSurfaceRequestHandler,
} from "../../plugin-workspace/surface";
import { USER_ACTIVATED_PARAM } from "../../plugin-workspace/surface/bridgeUserActivation";
import {
  dragIdOf,
  framePointOf,
  phaseOf,
  startParamsOf,
  type ChipDragStartParams,
  type FramePoint,
} from "./chipDragParams";
import {
  PLUGIN_CHIP_DRAG_CANCEL_REASON,
  PLUGIN_CHIP_DRAG_PHASE,
  PLUGIN_SURFACE_INSTANCE_ATTR,
} from "./constants";
import {
  beginPluginChipDrag,
  cancelPluginChipDrag,
  endPluginChipDrag,
  isPluginChipDragActive,
  movePluginChipDrag,
} from "./pluginChipDragSession";
import { findPluginChipDecl } from "./pluginChipPort";

export interface ChipDragBridgeDeps {
  findDecl: typeof findPluginChipDecl;
  /** 发起拖拽的那个界面实例的 iframe；不在主窗口里返回 null。 */
  frameOf: (instanceId: string) => HTMLIFrameElement | null;
  isSurfaceLive: (instanceId: string) => boolean;
}

function frameInDocument(instanceId: string): HTMLIFrameElement | null {
  const frames = document.querySelectorAll<HTMLIFrameElement>(
    `iframe[${PLUGIN_SURFACE_INSTANCE_ATTR}]`,
  );
  return (
    [...frames].find((frame) => frame.getAttribute(PLUGIN_SURFACE_INSTANCE_ATTR) === instanceId) ??
    null
  );
}

const DEFAULT_DEPS: ChipDragBridgeDeps = {
  findDecl: findPluginChipDecl,
  frameOf: frameInDocument,
  isSurfaceLive: (instanceId) => isPluginSurfaceLive(instanceId),
};

/** iframe 内坐标 → 主窗口视口坐标：加上 iframe 内容区（边框以内）的左上角。 */
export function frameToViewport(frame: HTMLIFrameElement, point: FramePoint): ViewportPoint {
  const rect = frame.getBoundingClientRect();
  return { x: rect.left + frame.clientLeft + point.x, y: rect.top + frame.clientTop + point.y };
}

interface DragOwner {
  dragId: string;
  instanceId: string;
}

interface PendingStart extends DragOwner {
  ready: Promise<void>;
}

export function createChipDragBridgeHandler(
  deps: ChipDragBridgeDeps = DEFAULT_DEPS,
): PluginSurfaceRequestHandler {
  let owner: DragOwner | null = null;
  // start 要先 await 查声明；这期间插件已经在发 move / end，先等 start 落定再核对，免得被误判失效。
  let pending: PendingStart | null = null;

  const ownedDragId = async (params: Record<string, unknown>, context: PluginSurfaceContext) => {
    const dragId = dragIdOf(params);
    const waiting = pending;
    if (waiting?.dragId === dragId && waiting.instanceId === context.instanceId) {
      await waiting.ready;
    }
    const owned = owner?.dragId === dragId && owner.instanceId === context.instanceId;
    if (!owned || !isPluginChipDragActive(dragId)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_CHIP_DRAG_NOT_ACTIVE,
        "this drag has ended, expired, was cancelled, or belongs to another surface",
      );
    }
    return dragId;
  };

  const viewportPoint = (instanceId: string, point: FramePoint): ViewportPoint | null => {
    const frame = deps.frameOf(instanceId);
    return frame ? frameToViewport(frame, point) : null;
  };

  const start = async (params: Record<string, unknown>, context: PluginSurfaceContext) => {
    if (params[USER_ACTIVATED_PARAM] !== true) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
        "chat.chip_drag start requires a user gesture",
      );
    }
    const parsed = startParamsOf(params);
    let markReady = () => {};
    const ready = new Promise<void>((resolve) => {
      markReady = resolve;
    });
    const self: PendingStart = { dragId: parsed.dragId, instanceId: context.instanceId, ready };
    pending = self;
    try {
      return await startSession(parsed, context, markReady);
    } finally {
      markReady();
      if (pending === self) pending = null;
    }
  };

  const startSession = async (
    { dragId, chipId, overrides, point }: ChipDragStartParams,
    context: PluginSurfaceContext,
    markReady: () => void,
  ) => {
    const decl = await deps.findDecl(context.pluginId, chipId);
    if (!decl) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_CHAT_CHIP_NOT_DECLARED,
        `chat chip "${chipId}" is not declared`,
      );
    }
    const { instanceId } = context;
    const frame = deps.frameOf(instanceId);
    if (!frame) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
        "chat.chip_drag is only available in the main window",
      );
    }
    return new Promise<{ inserted: boolean }>((resolve) => {
      beginPluginChipDrag({
        dragId,
        draft: { pluginId: context.pluginId, chipId, ...(overrides ? { overrides } : {}) },
        source: "surface",
        decl,
        isSourceAlive: () => deps.isSurfaceLive(instanceId) && frame.isConnected,
        onSettled: (outcome) => {
          if (owner?.dragId === dragId) owner = null;
          resolve({ inserted: outcome.inserted });
        },
      });
      // 放在 begin 之后：begin 会先结束旧会话，旧会话的回调会清掉旧的 owner。
      owner = { dragId, instanceId };
      movePluginChipDrag(dragId, frameToViewport(frame, point));
      markReady();
    });
  };

  return async ({ envelope, context }) => {
    const { params } = envelope;
    const phase = phaseOf(params);
    if (phase === PLUGIN_CHIP_DRAG_PHASE.START) return start(params, context);
    const dragId = await ownedDragId(params, context);
    if (phase === PLUGIN_CHIP_DRAG_PHASE.CANCEL) {
      cancelPluginChipDrag(dragId, PLUGIN_CHIP_DRAG_CANCEL_REASON.PLUGIN);
      return {};
    }
    const point = viewportPoint(context.instanceId, framePointOf(params));
    if (phase === PLUGIN_CHIP_DRAG_PHASE.MOVE) {
      movePluginChipDrag(dragId, point);
      return {};
    }
    return endPluginChipDrag(dragId, point);
  };
}

/** 主窗口挂上 `chat.chip_drag`；返回注销函数。 */
export function installPluginChipDrag(): () => void {
  return registerPluginSurfaceMethodHandler(
    PLUGIN_WORKSPACE_METHOD.CHAT_CHIP_DRAG,
    createChipDragBridgeHandler(),
  );
}
