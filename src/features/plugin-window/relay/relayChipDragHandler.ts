/**
 * 主窗口这一端：插件窗口里拖起的包裹（`chat.chip_drag`，拖拽契约 §5）。
 *
 * - 中继 `start`：按宿主给的 `plugin_id` 查清单声明（查不到按 `PLUGIN_CHAT_CHIP_NOT_DECLARED` 拒绝），
 *   开主窗口拖拽会话（把查到的声明一并交过去，免得再查），把声明回给壳页画预览
 *   （窗口里没有 `plugin_chat_chip_list` 白名单）；
 * - 中继 `end`：按宿主读系统光标算出的 `host_point` 落点，用 start 时存下的草稿插入，回 `{ inserted }`。
 *   插件发的 end 与宿主确认松手后代发的 end（`relay::deliver_chip_drop`）走同一条路，宿主保证只来一条；
 * - 宿主事件 `plugin_chip_drag_window_signal`：move / cancel 转给拖拽会话。
 *
 * 坐标只认宿主写的 `host_point`，插件报的 `x` / `y` 宿主已删掉。字段清洗、长度上限由宿主 resolve 负责，
 * 这里不清洗、不截断。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import type { ViewportPoint } from "../../../platform/chatDropTargets";
import { logger } from "../../../platform/log";
import {
  listenPluginChipDragWindowSignal,
  PLUGIN_CHIP_DRAG_WINDOW_SIGNAL_KIND as KIND,
  type PluginChipDragWindowSignalPayload,
} from "../../../platform/pluginChipDrag";
import type { UnlistenFn } from "../../../platform/listen";
import {
  beginPluginChipDrag,
  cancelPluginChipDrag,
  endPluginChipDrag,
  movePluginChipDrag,
  type BeginPluginChipDragInput,
} from "../../chat/plugin-chip-drag/pluginChipDragSession";
import { findPluginChipDecl } from "../../chat/plugin-chip-drag/pluginChipPort";
import { bridgeError } from "../../plugin-workspace/bridgeMessaging";
import {
  CHIP_DRAG_ERROR,
  CHIP_DRAG_LOG_TAG as TAG,
  CHIP_DRAG_PARAM as PARAM,
  CHIP_DRAG_PHASE as PHASE,
  CHIP_DRAG_REASON,
  PLUGIN_CHIP_DRAG_METHOD,
  WINDOW_DRAG_KEY_PREFIX,
} from "../chipDrag/constants";
import type { PluginWindowRelayContext, PluginWindowRelayHandler } from "./relayHandlers";
import { registerPluginWindowRelayHandler } from "./relayHandlers";

export interface RelayChipDragDeps {
  findDecl: typeof findPluginChipDecl;
  begin: typeof beginPluginChipDrag;
  move: typeof movePluginChipDrag;
  end: typeof endPluginChipDrag;
  cancel: typeof cancelPluginChipDrag;
  listen: (handler: (payload: PluginChipDragWindowSignalPayload) => void) => Promise<UnlistenFn>;
}

export const liveRelayChipDragDeps: RelayChipDragDeps = {
  findDecl: findPluginChipDecl,
  begin: beginPluginChipDrag,
  move: movePluginChipDrag,
  end: endPluginChipDrag,
  cancel: cancelPluginChipDrag,
  listen: listenPluginChipDragWindowSignal,
};

/** 主窗口会话键：窗口实例 + drag_id，与主窗口内拖拽的键互不相撞。 */
export function windowDragKey(instanceId: string, dragId: string): string {
  return `${WINDOW_DRAG_KEY_PREFIX}${instanceId}:${dragId}`;
}

function invalid(field: string): Error {
  return bridgeError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST, `invalid ${field}`);
}

function stringParam(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" ? value : undefined;
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = stringParam(params, key);
  if (!value) throw invalid(key);
  return value;
}

/** 宿主写的落点；缺失或形状不对按「不在主窗口内」。 */
export function hostPoint(params: Record<string, unknown>): ViewportPoint | null {
  const raw = params[PARAM.HOST_POINT];
  if (typeof raw !== "object" || raw === null) return null;
  const { x, y } = raw as Record<string, unknown>;
  return typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
    ? { x, y }
    : null;
}

type ChipDraft = BeginPluginChipDragInput["draft"];

/** 插件给的草稿字段原样转（宿主 resolve 负责清洗与上限）。 */
function draftOf(params: Record<string, unknown>, context: PluginWindowRelayContext): ChipDraft {
  const files = params[PARAM.FILES];
  const overrides: NonNullable<ChipDraft["overrides"]> = {};
  const label = stringParam(params, PARAM.LABEL);
  const ref = stringParam(params, PARAM.REF);
  const text = stringParam(params, PARAM.TEXT);
  if (label !== undefined) overrides.label = label;
  if (ref !== undefined) overrides.ref = ref;
  if (text !== undefined) overrides.text = text;
  if (Array.isArray(files) && files.every((item) => typeof item === "string")) {
    overrides.files = files;
  }
  return { pluginId: context.pluginId, chipId: requiredString(params, PARAM.CHIP), overrides };
}

export function createRelayChipDragHandler(deps: RelayChipDragDeps): PluginWindowRelayHandler {
  return async (_method, params, context) => {
    const dragId = requiredString(params, PARAM.DRAG_ID);
    const key = windowDragKey(context.instanceId, dragId);
    const phase = params[PARAM.PHASE];
    if (phase === PHASE.START) {
      const draft = draftOf(params, context);
      const decl = await deps.findDecl(context.pluginId, draft.chipId);
      if (!decl) {
        throw bridgeError(CHIP_DRAG_ERROR.CHIP_NOT_DECLARED, "chat chip is not declared");
      }
      deps.begin({ dragId: key, draft, source: "window", decl });
      deps.move(key, hostPoint(params));
      return { decl };
    }
    if (phase === PHASE.END) return deps.end(key, hostPoint(params));
    throw invalid(PARAM.PHASE);
  };
}

/** 宿主信号 → 拖拽会话。 */
export function dispatchChipDragWindowSignal(
  payload: PluginChipDragWindowSignalPayload,
  deps: Pick<RelayChipDragDeps, "move" | "cancel">,
): void {
  const key = windowDragKey(payload.instance_id, payload.drag_id);
  if (payload.kind === KIND.MOVE) deps.move(key, payload.point ?? null);
  else if (payload.kind === KIND.CANCEL) {
    deps.cancel(key, payload.reason ?? CHIP_DRAG_REASON.PLUGIN);
  }
}

/** 只在主窗口装（随窗口中继主窗口端）；返回卸下函数。 */
export function installRelayChipDragMain(
  deps: RelayChipDragDeps = liveRelayChipDragDeps,
): () => void {
  const offHandler = registerPluginWindowRelayHandler(
    [PLUGIN_CHIP_DRAG_METHOD],
    createRelayChipDragHandler(deps),
  );
  const off = Promise.resolve()
    .then(() => deps.listen((payload) => dispatchChipDragWindowSignal(payload, deps)))
    .catch((error: unknown) => {
      logger.warn(`${TAG} subscribe window signal failed`, { error: String(error) });
      return null;
    });
  return () => {
    offHandler();
    void off.then((dispose) => dispose?.());
  };
}
