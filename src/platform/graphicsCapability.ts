/**
 * 本机图形性能判定（宿主 `commands::graphics_capability`）。
 *
 * 只有 Linux 真正探测；Windows / macOS 恒返回 `verdict="not_applicable"`、
 * `lowPerformance=false`。宿主进程内只采集一次，重复调用拿到同一份结论。
 */
import type { GraphicsCapability } from "../generated/commands";
import { LINUX_CMD } from "./linuxCommands";
import { invokeCommand } from "./invoke";

export type { GraphicsCapability };

export function probeGraphicsCapability(): Promise<GraphicsCapability> {
  return invokeCommand<GraphicsCapability>(LINUX_CMD.GRAPHICS_CAPABILITY_PROBE);
}
