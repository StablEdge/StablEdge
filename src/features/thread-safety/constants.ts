/**
 * 对话安全档的具名常量（docs/mode/手机安全档契约.md）。取值由宿主枚举经 codegen 给出类型，
 * 这里只做具名常量，`satisfies` 保证与生成类型一致。
 */
import type {
  ThreadSafetyInitiator,
  ThreadSafetyLevel,
  ThreadSafetyReason,
  ThreadSafetySource,
} from "../../generated/commands";

/** 档位：需要确认 / 自动放行。 */
export const SAFETY_LEVEL = {
  CONFIRM: "confirm",
  AUTO_ALLOW: "auto_allow",
} as const satisfies Record<string, ThreadSafetyLevel>;

/** 生效档位的来源：跟随全局 / 桌面设置 / 手机临时放宽。 */
export const SAFETY_SOURCE = {
  GLOBAL: "global",
  DESKTOP: "desktop",
  MOBILE: "mobile",
} as const satisfies Record<string, ThreadSafetySource>;

/** 变化的发起方（事件 `thread_safety_changed.initiator`）。 */
export const SAFETY_INITIATOR = {
  DESKTOP: "desktop",
  MOBILE: "mobile",
  HOST: "host",
} as const satisfies Record<string, ThreadSafetyInitiator>;

/** 变化原因里前端要区分的取值（事件 `thread_safety_changed.reason`）。 */
export const SAFETY_REASON = {
  IMPORTED: "imported",
} as const satisfies Record<string, ThreadSafetyReason>;

/** 手机放宽剩余时间按分钟显示。 */
export const MINUTE_MS = 60_000;

/** 安全档写入失败的应用内提示多久后自动收起。 */
export const SAFETY_FAILURE_DISMISS_MS = 6_000;
