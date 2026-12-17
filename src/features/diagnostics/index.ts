/**
 * Diagnostics 域 features barrel。
 *
 * P6-6：第一个钉死的 features 样板，承接原 `src/components/Diagnostics/`
 * 内的页面级组装（`StartupFailurePage`）。
 *
 * 后续若新增"诊断"相关的子 feature，按 `<feature-name>/{...,index.ts}`
 * 结构落到本目录下，并在此 barrel 暴露。
 */

export { StartupFailurePage } from "./startup-failure-page";
export { StorageUpgradeGate } from "./storage-upgrade";
export { installWorkspaceRendererHeartbeat } from "./renderer-health";
