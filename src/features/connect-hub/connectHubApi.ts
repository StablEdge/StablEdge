/** 连接与账号中心的宿主调用：只有总览这一条，只读，不带任何令牌。 */
import type { ConnectHubOverview } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";

export function loadConnectHubOverview(): Promise<ConnectHubOverview> {
  return invokeCmd(CMD.CONNECT_HUB_OVERVIEW);
}
