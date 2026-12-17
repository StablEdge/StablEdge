/**
 * 插件独立窗口（`docs/mode/插件窗口能力方案.md` §6–§8）的命令 args / result 契约。
 *
 * 与 `mcpCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface CommandContracts extends`
 * 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * - 壳页（`plugin-window-*`）调用：open / close / focus / set_title / set_layout / bootstrap /
 *   reveal / set_position / displays；其余命令被宿主 invoke 守卫拒绝。
 * - 工作区窗口调用：open / close / focus（代插件转发或宿主列表）与 list。
 * - `plugin_window_yield_topmost` 只允许主窗口：安全弹窗打开时 `suspend=true` 取租约，
 *   关闭时 `suspend=false` 带租约释放。
 * - `plugin_window_auth_gate` 只允许主窗口：停在登录 / 改密页时 `signedIn=false`（关掉全部插件窗口），
 *   进主界面时 `signedIn=true`（宿主核对已登录后按常驻名单重开）。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";
import type { PluginWindowRelayCommandContracts } from "./pluginWindowRelayCommands";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

/** Q459 窗口中继两条（`plugin_window_relay_invoke` / `_main`）见 `pluginWindowRelayCommands.ts`。 */
export interface PluginWindowCommandContracts extends PluginWindowRelayCommandContracts {
  plugin_window_open: {
    args: { request: P<"pluginWindowOpen">[0] };
    result: R<"pluginWindowOpen">;
  };
  plugin_window_close: {
    args: { request: P<"pluginWindowClose">[0] };
    result: R<"pluginWindowClose">;
  };
  plugin_window_focus: {
    args: { request: P<"pluginWindowFocus">[0] };
    result: R<"pluginWindowFocus">;
  };
  plugin_window_set_title: {
    args: { title: P<"pluginWindowSetTitle">[0] };
    result: R<"pluginWindowSetTitle">;
  };
  plugin_window_set_layout: {
    args: { layoutId: P<"pluginWindowSetLayout">[0] };
    result: R<"pluginWindowSetLayout">;
  };
  plugin_window_bootstrap: { result: R<"pluginWindowBootstrap"> };
  plugin_window_reveal: { result: R<"pluginWindowReveal"> };
  plugin_window_list: { result: R<"pluginWindowList"> };
  plugin_window_set_position: {
    args: { request: P<"pluginWindowSetPosition">[0] };
    result: R<"pluginWindowSetPosition">;
  };
  plugin_window_displays: { result: R<"pluginWindowDisplays"> };
  plugin_window_yield_topmost: {
    args: {
      suspend: P<"pluginWindowYieldTopmost">[0];
      lease: P<"pluginWindowYieldTopmost">[1];
    };
    result: R<"pluginWindowYieldTopmost">;
  };
  plugin_window_auth_gate: {
    args: { signedIn: P<"pluginWindowAuthGate">[0] };
    result: R<"pluginWindowAuthGate">;
  };
  /** W4 窗口间通信：宿主按调用方 label / 会话裁定插件，`emit_to` 同插件窗口。 */
  plugin_surface_post_message: {
    args: { request: P<"pluginSurfacePostMessage">[0] };
    result: R<"pluginSurfacePostMessage">;
  };
  /** Q140：插件窗口按白名单订阅宿主事件，payload 经 `channel`（`Channel` 序列化串）推回。 */
  plugin_window_listen: {
    args: { event: P<"pluginWindowListen">[0]; channel: P<"pluginWindowListen">[1] };
    result: R<"pluginWindowListen">;
  };
  plugin_window_unlisten: {
    args: { id: P<"pluginWindowUnlisten">[0] };
    result: R<"pluginWindowUnlisten">;
  };
}
