/**
 * `chat.insert_chip`（草案 §3）：插件界面把自己声明的包裹放进对话输入框。
 *
 * - 不要权限，但必须来自用户手势。`user_activated` 不是插件自己报的值：侧栏、整页由
 *   `PluginSurfaceHost` 在收消息入口按浏览器激活状态改写，独立窗口由窗口壳页核实后经宿主中继带来
 *   （和 `agent.lite.reveal` 同一判法）。没有手势返回 `PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED`。
 * - 插件身份（`pluginId`）只取宿主给的上下文，插件传不进来。
 * - 落点见 `chatChipTarget.ts`；哪栏都没有输入框报 `PLUGIN_CHAT_CHIP_NO_COMPOSER`。
 * - chip 未声明、插件停用、资源无效、太大：透传宿主错误码。
 * - 放入后不发送。
 */
import { PLUGIN_WORKSPACE_ERROR } from "../../../generated/pluginWorkspaceProtocol";
import { logger } from "../../../platform/log";
import {
  insertPluginChip,
  resolvePluginChip,
  type PluginChatChipOverrides,
  type PluginChipRequest,
} from "../../chat/plugin-chip";
import { bridgeError, requiredString } from "../bridgeMessaging";
import { USER_ACTIVATED_PARAM } from "../surface/bridgeUserActivation";
import { chatChipNoComposerError, toChatChipBridgeError } from "./chatChipErrors";
import { chatChipComposerTarget, chatChipTargetThread, chatChipThreadId } from "./chatChipTarget";
import { CHAT_CHIP_INSERTED_RESULT, CHAT_CHIP_LOG_TAG, CHAT_CHIP_PARAM } from "./constants";

type Params = Record<string, unknown>;

/** 一次桥调用：身份与手势都由宿主给。 */
export interface ChatChipBridgeCall {
  pluginId: string;
  /** 发起的界面实例；独立窗口不在侧栏插件块里，落点按聚焦栏。 */
  instanceId: string | null;
  params: Params;
  userActivated: boolean;
}

function optionalString(params: Params, field: string): string | undefined {
  const value = params[field];
  if (value === undefined || value === null) return undefined;
  return requiredString(value, field);
}

function optionalFiles(params: Params): string[] | undefined {
  const value = params[CHAT_CHIP_PARAM.FILES];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
      `${CHAT_CHIP_PARAM.FILES} must be an array of strings`,
    );
  }
  return value;
}

/** 桥参数 → 包裹请求；长度、路径、大小由宿主 resolve 时校验（超限拒绝，不截断）。 */
export function chatChipRequestOf(pluginId: string, params: Params): PluginChipRequest {
  const chipId = requiredString(params[CHAT_CHIP_PARAM.CHIP], CHAT_CHIP_PARAM.CHIP);
  const label = optionalString(params, CHAT_CHIP_PARAM.LABEL);
  const ref = optionalString(params, CHAT_CHIP_PARAM.REF);
  const text = optionalString(params, CHAT_CHIP_PARAM.TEXT);
  const files = optionalFiles(params);
  const overrides: PluginChatChipOverrides = {
    ...(label === undefined ? {} : { label }),
    ...(ref === undefined ? {} : { ref }),
    ...(text === undefined ? {} : { text }),
    ...(files === undefined ? {} : { files }),
  };
  return Object.keys(overrides).length > 0 ? { pluginId, chipId, overrides } : { pluginId, chipId };
}

export async function insertChatChipFromBridge(
  call: ChatChipBridgeCall,
): Promise<typeof CHAT_CHIP_INSERTED_RESULT> {
  if (!call.userActivated) {
    throw bridgeError(
      PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED,
      "chat.insert_chip requires a user gesture",
    );
  }
  const request = chatChipRequestOf(call.pluginId, call.params);
  const threadId = chatChipTargetThread(call.instanceId);
  // 先确认有输入框再让宿主复制附件，免得白复制一份。
  if (!chatChipComposerTarget(threadId)) throw chatChipNoComposerError();
  let chip: Awaited<ReturnType<typeof resolvePluginChip>>;
  try {
    chip = await resolvePluginChip(request, chatChipThreadId(threadId));
  } catch (error: unknown) {
    logger.warn(`${CHAT_CHIP_LOG_TAG} resolve failed`, {
      pluginId: call.pluginId,
      chipId: request.chipId,
      error: String(error),
    });
    throw toChatChipBridgeError(error);
  }
  // 宿主复制附件期间栏可能关了或换了对话：按复制前定下的对话重新取一次输入框。
  const target = chatChipComposerTarget(threadId);
  if (!target) throw chatChipNoComposerError();
  insertPluginChip(target, chip);
  return CHAT_CHIP_INSERTED_RESULT;
}

/** 桥参数里宿主改写过的手势位。 */
export function bridgeUserActivated(params: Params): boolean {
  return params[USER_ACTIVATED_PARAM] === true;
}
