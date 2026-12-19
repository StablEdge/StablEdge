/**
 * Skill 脚本沙箱的状态报告（宿主 `commands::sandbox_status`）。
 *
 * 只有 Linux 真的去查，而且每次调用都重新探测一遍；Windows / macOS 恒返回
 * `system="not_applicable"`、`usable=false`、`reason="NOT_APPLICABLE"`，调用方先看 `system`。
 * 报告只用于展示和诊断，不是开关：功能能不能跑由宿主的执行路径决定。
 * 原因码整表见 `docs/error-codes.md` 的 55.3 节；`reason` 是开放集合，要能处理不认识的码。
 */
import type { SandboxStatus } from "../generated/commands";
import { LINUX_CMD } from "./linuxCommands";
import { invokeCommand } from "./invoke";

export type { SandboxStatus };

export function querySandboxStatus(): Promise<SandboxStatus> {
  return invokeCommand<SandboxStatus>(LINUX_CMD.SANDBOX_STATUS_QUERY);
}
