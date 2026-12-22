/**
 * 开机启动读写（宿主 `commands::autostart`）。
 *
 * Windows 下与安装器共用 HKCU `Run\StablEdge` 一项；macOS 写用户级 LaunchAgent
 * （`~/Library/LaunchAgents/<bundle id>.autostart.plist`）。`supported=false` 时调用方应隐藏开关。
 */
import type { AutostartStatus } from "../generated/commands";
import { CMD } from "./commands";
import { invokeCommand } from "./invoke";

export type { AutostartStatus };

export function getAutostartStatus(): Promise<AutostartStatus> {
  return invokeCommand<AutostartStatus>(CMD.APP_AUTOSTART_GET);
}

export function setAutostartEnabled(enabled: boolean): Promise<AutostartStatus> {
  return invokeCommand<AutostartStatus>(CMD.APP_AUTOSTART_SET, { enabled });
}
