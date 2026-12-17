/**
 * Agent 操作用户浏览器标签的指示条事件（started / step / ended），详见 docs/events.md「指示条事件」。
 *
 * 与 `threadEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值来自 `src/generated/ipc_constants.ts`（宿主 `ipc::constants::browser_acting_events`）。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  BrowserTabAgentActingEndedPayload,
  BrowserTabAgentActingStartedPayload,
  BrowserTabAgentActingStepPayload,
} from "../generated/commands";

export const BROWSER_ACTING_HOST_EVENT = {
  /** Agent 开始操作某个用户标签（指示条出现）。 */
  BROWSER_TAB_AGENT_ACTING_STARTED: HOST_EVENT.BROWSER_TAB_AGENT_ACTING_STARTED,
  /** Agent 在用户标签上执行了一步；`step` 为 `editor.browserAgent.step.*` 的 i18n key。 */
  BROWSER_TAB_AGENT_ACTING_STEP: HOST_EVENT.BROWSER_TAB_AGENT_ACTING_STEP,
  /** 操作结束；`reason` ∈ done / error / stopped / took_over。 */
  BROWSER_TAB_AGENT_ACTING_ENDED: HOST_EVENT.BROWSER_TAB_AGENT_ACTING_ENDED,
} as const;

/** `BROWSER_ACTING_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface BrowserActingHostEventPayloadMap {
  [BROWSER_ACTING_HOST_EVENT.BROWSER_TAB_AGENT_ACTING_STARTED]: BrowserTabAgentActingStartedPayload;
  [BROWSER_ACTING_HOST_EVENT.BROWSER_TAB_AGENT_ACTING_STEP]: BrowserTabAgentActingStepPayload;
  [BROWSER_ACTING_HOST_EVENT.BROWSER_TAB_AGENT_ACTING_ENDED]: BrowserTabAgentActingEndedPayload;
}
