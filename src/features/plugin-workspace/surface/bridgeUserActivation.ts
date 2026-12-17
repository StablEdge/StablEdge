import { logger } from "../../../platform/log";
import type { BridgeEnvelope } from "../bridgeValidation";
import type { PluginSurfaceHostKind } from "./pluginSurfaceConstants";

/**
 * 入口核实「用户刚点击过」（Q-69）。
 *
 * `params.user_activated` 是插件页面里的 SDK 自己填的，插件绕开 SDK 就能写 true。这里在唯一的
 * 收消息入口按浏览器给的激活状态改写它：改写值 = 插件自称为真 且 浏览器判定为真。下游
 * （`ui.open_external`、`window.open`、`window.focus`、`window.set_position`）照旧读这个字段，
 * 改成 false 后由它们现有的逻辑拒绝。
 *
 * 浏览器判定：
 * - 主路径：SDK 发消息时带 `includeUserActivation: true`，浏览器把发消息那个 iframe 当时的激活
 *   状态填在消息事件的 `userActivation` 上，插件伪造不了，也分得清点的是插件还是宿主界面。
 *   为 null 说明发送方没带这个选项（不是经 SDK 发的），按未激活处理。
 * - 降级：内核的消息事件没有 `userActivation`（如 macOS WebKit）时，读宿主页面自己的
 *   `navigator.userActivation`。它比主路径弱：分不清用户点的是宿主界面还是插件界面，用户点一下
 *   宿主界面，插件就能趁这几秒通过。domode 只做 Windows，这条路径只靠单测覆盖。
 * - 两个都拿不到：判为假。
 */

/** 插件自报用户激活的参数键。 */
export const USER_ACTIVATED_PARAM = "user_activated";
/** 浏览器激活状态的属性名：消息事件上（主路径）与 `navigator` 上（降级）同名。 */
const USER_ACTIVATION_KEY = "userActivation";
const UNCONFIRMED_ACTIVATION_WARNING =
  "[plugin-workspace] plugin claimed user activation that the browser did not confirm";

/** 浏览器激活状态的来源：默认读当前运行时，单测注入。 */
export interface UserActivationSource {
  /** 当前内核的消息事件是否带 `userActivation`。 */
  messageEventSupported: () => boolean;
  /** 宿主页面自身当前是否处于用户激活状态（降级路径）。 */
  hostPageActive: () => boolean;
}

/** 核实器所属的 surface，只用于 warn 日志。 */
export interface BridgeUserActivationSurface {
  pluginId: string;
  surfaceKind: PluginSurfaceHostKind;
}

/** 单个 surface 的核实器；每个 surface 一份。 */
export interface BridgeUserActivation {
  /** 带 `user_activated` 键的返回改写后的新信封；不带的原样返回。不修改入参。 */
  verify: (event: MessageEvent, envelope: BridgeEnvelope) => BridgeEnvelope;
}

function isActiveState(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && "isActive" in value && value.isActive === true
  );
}

const runtimeUserActivationSource: UserActivationSource = {
  messageEventSupported: () =>
    typeof MessageEvent !== "undefined" && USER_ACTIVATION_KEY in MessageEvent.prototype,
  hostPageActive: () =>
    typeof navigator !== "undefined" &&
    USER_ACTIVATION_KEY in navigator &&
    isActiveState(navigator[USER_ACTIVATION_KEY]),
};

function browserConfirms(event: MessageEvent, source: UserActivationSource): boolean {
  if (source.messageEventSupported()) {
    return USER_ACTIVATION_KEY in event && isActiveState(event[USER_ACTIVATION_KEY]);
  }
  return source.hostPageActive();
}

export function createBridgeUserActivation(
  surface: BridgeUserActivationSurface,
  source: UserActivationSource = runtimeUserActivationSource,
): BridgeUserActivation {
  // 同一 surface 同一方法只记第一次，避免插件反复伪造刷日志。
  const warnedMethods = new Set<string>();
  return {
    verify(event, envelope) {
      const { params } = envelope;
      if (!Object.hasOwn(params, USER_ACTIVATED_PARAM)) return envelope;
      const claimed = params[USER_ACTIVATED_PARAM] === true;
      const confirmed = claimed && browserConfirms(event, source);
      if (claimed && !confirmed && !warnedMethods.has(envelope.method)) {
        warnedMethods.add(envelope.method);
        // 只带插件 id、方法名与 surface 类型：参数里可能有 URL 等用户数据。
        logger.warn(UNCONFIRMED_ACTIVATION_WARNING, {
          plugin_id: surface.pluginId,
          method: envelope.method,
          surface_kind: surface.surfaceKind,
        });
      }
      return { ...envelope, params: { ...params, [USER_ACTIVATED_PARAM]: confirmed } };
    },
  };
}
