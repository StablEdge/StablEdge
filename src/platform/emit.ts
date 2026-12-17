/**
 * 统一的 Tauri `emit` 封装（前端内部 UI 事件侧）。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：所有跨窗口事件必须登记名称与 payload 结构；`emit` 首参一律来自
 *   `src/platform/events.ts` 的 `EVENT.UI.*` 常量（§2.5）。
 * - §7.4：**禁止业务文件直接 `import { emit } from '@tauri-apps/api/event'`**，
 *   一律经 `src/platform/*` 收敛。本文件是 `listen.ts` 的 `emit` 对偶——
 *   当前只覆盖 `EVENT.UI.*`（前端内部事件：`skills_changed` /
 *   `auth_token_updated` / `auth_logout`），宿主 → 前端的 `EVENT.HOST.*`
 *   不走本入口（那是 Rust 侧 `AppHandle::emit` 的事）。
 *
 * 相较于直接 `emit<PayloadType>(EVENT.UI.XXX, payload)`：
 * - `payload` 的类型由 `EVENT.UI.*` 的字面量常量决定（走 `events.ts` 里
 *   的 `UiEventPayloadMap`），调用方**写错事件名或 payload 结构**都会在
 *   编译期报错。
 * - 和 `invoke.ts` / `listen.ts` 同源思路——运行期行为与 Tauri 原生
 *   `emit` 一致，只是多了一层编译期契约门禁。
 *
 * **不导出 emitHostEvent**：`EVENT.HOST.*` 是"宿主 → 前端"的单向事件，
 * 前端 emit 宿主事件名属语义污染——如有需求应通过 `invokeCmd` 让宿主转
 * 发，而不是前端假冒宿主身份 emit。
 */
import { emit } from "@tauri-apps/api/event";
import { EVENT, type UiEventName, type UiEventPayloadMap } from "./events";

/**
 * 发送前端内部事件（`EVENT.UI.*`）。
 *
 * `payload` 为空对象的事件（`AUTH_LOGOUT` / `SKILLS_CHANGED`）可以传
 * `{}` 或省略第二参。
 *
 * @example
 * ```ts
 * // 技能集合变更后通知所有订阅方刷新
 * await emitUiEvent(EVENT.UI.SKILLS_CHANGED, {});
 *
 * // 登录 token 刷新后广播
 * await emitUiEvent(EVENT.UI.AUTH_TOKEN_UPDATED, { token: "..." });
 * ```
 */
export function emitUiEvent<N extends UiEventName>(
  name: N,
  payload: UiEventPayloadMap[N],
): Promise<void> {
  return emit(name, payload);
}

/**
 * `EVENT.UI.*` 字面量常量的 re-export。
 *
 * 为什么存在：业务文件 `import { emitUiEvent, EVENT } from "../../platform/emit"`
 * 一次 import 完成"发送 + 事件名"两件事，避免 `emit` 和 `events` 两个
 * 模块混合 import 让调用点看起来像写多了（与 `listen.ts` 不同：那边
 * 事件名 import 与 React 生命周期分层耦合更紧，re-export 意义不大）。
 */
export { EVENT };
