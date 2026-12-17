import type { McpServerDetail } from "../../../generated/commands";
import { mcpApi } from "./mcpApi";

/**
 * 「信任并启用」：按卡片上显示的指纹信任（配置在此期间变了宿主会拒绝），再打开开关。
 * 能力中心的启用确认卡和对话里安装卡批准后的「信任并启用」共用这一条。
 */
export async function trustAndEnable(detail: McpServerDetail): Promise<void> {
  const serverId = detail.record.id;
  await mcpApi.trustServer(serverId, detail.trustCard?.fingerprint ?? null);
  if (!detail.record.enabled) await mcpApi.setEnabled(serverId, true);
}
