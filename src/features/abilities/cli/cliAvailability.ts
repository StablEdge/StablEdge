import type { CliToolEntry } from "../../../generated/commands";
import { CLI_STATUS_INSTALLED, CLI_STATUS_ON_DEMAND, type CliToolStatus } from "./constants";

/** 状态本身是否可用：已安装，或 npx 条目按需下载（W4a 契约 §2.1）。 */
export function isCliStatusUsable(status: CliToolStatus): boolean {
  return status === CLI_STATUS_INSTALLED || status === CLI_STATUS_ON_DEMAND;
}

/**
 * 条目此刻是否对模型「可用」：`enabled && (installed || on_demand)`。
 *
 * 与宿主的对应：W4a-core 在 `src-tauri/src/cli/` 里用同一个筛选函数产出 `cli_list_available`
 * 和 `/secure/cli/index`（即 head 里的 `<cli_index>`），条件就是这两项，口径必须与它保持一致。
 * 「已装载 › 全部」不按它过滤（用户 11-24 定为方案 B）：和 CLI 页签一样读全量 `cli_list`、列出全部
 * 已登记的条目，停用的开关为关；两处卡片的开关能否打开看 `canToggleCliTool`。
 */
export function isCliToolAvailable(tool: Pick<CliToolEntry, "enabled" | "status">): boolean {
  return isCliToolEnabled(tool) && isCliStatusUsable(tool.status);
}

/** 只有状态可用（已安装 / 按需下载）的条目才能打开；已启用的条目随时可以关掉。 */
export function canToggleCliTool(tool: Pick<CliToolEntry, "enabled" | "status">): boolean {
  return isCliToolEnabled(tool) || isCliStatusUsable(tool.status);
}

/**
 * 是否已启用。宿主字段带 `#[serde(default)]`，生成类型里是可选的；缺省时与宿主默认值一致按未启用处理。
 */
export function isCliToolEnabled(tool: Pick<CliToolEntry, "enabled">): boolean {
  return tool.enabled ?? false;
}

/** 是否 npx 条目：登记了 npxSpec 的就是。 */
export function isNpxCliTool(tool: { npxSpec?: string | null }): boolean {
  return typeof tool.npxSpec === "string" && tool.npxSpec.length > 0;
}
