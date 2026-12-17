/**
 * 能力页宿主事件：本地 MCP 的服务器状态 / 工具目录 / 企业策略变化、CLI 登记表变化，
 * 以及 Skill 安装进度。
 *
 * 与 `threadEvents.ts` 同样从 `events.ts` 拆出控制体积：常量经展开并入 `EVENT.HOST`，
 * payload 映射经 `interface HostEventPayloadMap extends` 合并，调用方照旧写 `EVENT.HOST.X`。
 * 事件名的值仍来自 `src/generated/ipc_constants.ts`。
 *
 * 本文件不得 import `events.ts`（避免循环依赖）。
 */

import { HOST_EVENT } from "../generated/ipc_constants";
import type {
  CliAuthStatus,
  CliCatalogChangedPayload,
  McpCatalogChangedPayload,
  McpPolicyChangedPayload,
  McpServerStatusPayload,
} from "../generated/commands";

export const ABILITY_HOST_EVENT = {
  /** 本地 MCP：服务器状态变化 / 工具目录有差异 / 企业策略重载，详见 docs/events.md §2.32。 */
  MCP_SERVER_STATUS: HOST_EVENT.MCP_SERVER_STATUS,
  MCP_CATALOG_CHANGED: HOST_EVENT.MCP_CATALOG_CHANGED,
  MCP_POLICY_CHANGED: HOST_EVENT.MCP_POLICY_CHANGED,
  /** CLI 登记表有写入（扫描 / 增删改 / 启停 / 重新检测）；前端只重读列表，不依赖 payload。 */
  CLI_CATALOG_CHANGED: HOST_EVENT.CLI_CATALOG_CHANGED,
  /** 推荐目录 CLI 的登录状态变化（payload 即最新状态），详见 docs/events.md §2.32.2。 */
  CLI_AUTH_CHANGED: HOST_EVENT.CLI_AUTH_CHANGED,
  /** Skill 安装预览 / 提交的进度（下载 / 解包 / 校验），详见 docs/events.md §2.0.1。 */
  SKILL_INSTALL_PROGRESS: HOST_EVENT.SKILL_INSTALL_PROGRESS,
} as const;

/** `skill_install_progress` 的阶段（与 Rust `skill_install::progress::PHASE_*` 一致）。 */
export const SKILL_INSTALL_PROGRESS_PHASE = {
  downloading: "downloading",
  extracting: "extracting",
  verifying: "verifying",
} as const;

export type SkillInstallProgressPhase =
  (typeof SKILL_INSTALL_PROGRESS_PHASE)[keyof typeof SKILL_INSTALL_PROGRESS_PHASE];

/**
 * `skill_install_progress` payload（Rust `SkillInstallProgressPayload`，未进 specta 导出，按契约手写）。
 * downloading 阶段是字节数（`total = 0` 表示服务器没给长度），其余阶段是条目 / 文件数。
 */
export interface SkillInstallProgressPayload {
  phase: SkillInstallProgressPhase;
  processed: number;
  total: number;
}

/** `ABILITY_HOST_EVENT.*` → payload 类型的映射，并入 `HostEventPayloadMap`。 */
export interface AbilityHostEventPayloadMap {
  [ABILITY_HOST_EVENT.MCP_SERVER_STATUS]: McpServerStatusPayload;
  [ABILITY_HOST_EVENT.MCP_CATALOG_CHANGED]: McpCatalogChangedPayload;
  [ABILITY_HOST_EVENT.MCP_POLICY_CHANGED]: McpPolicyChangedPayload;
  [ABILITY_HOST_EVENT.CLI_CATALOG_CHANGED]: CliCatalogChangedPayload;
  [ABILITY_HOST_EVENT.CLI_AUTH_CHANGED]: CliAuthStatus;
  [ABILITY_HOST_EVENT.SKILL_INSTALL_PROGRESS]: SkillInstallProgressPayload;
}
