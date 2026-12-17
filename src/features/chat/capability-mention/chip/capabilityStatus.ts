/**
 * 能力包裹的「当前」状态（纯函数）：输入框包裹、已发气泡、悬停卡共用一套判定。
 *
 * 口径照 UIUX 稿第 2 节：
 * - 当前模式不允许本地能力（只对输入框）→ 不可用，circle-alert；
 * - 本机已经找不到 → 不可用（已移除），circle-alert；
 * - MCP 工具：所属服务不可用 → 跟随服务（triangle-alert）；工具本身被关 / 待审核 →
 *   circle-alert；服务连接有问题但还能用 → 提醒（unplug，琥珀色）；
 * - MCP 服务不可用 → triangle-alert；故障 / 重连中 → 提醒（unplug）；
 * - 插件 / CLI 不可用 → circle-alert。CLI 按需下载只是提示，不算提醒。
 * 快照还没读过时一律按可用画，不误报「已移除」。
 */
import type { CapabilityRef } from "../../../../entities/chat";
import { parseMcpToolName } from "../../../abilities/mcp/mcpView";
import type { CapabilityIconName } from "./capabilityChipStyles";
import { capabilityKey } from "../ref/capabilityRef";
import type { CapabilityLookup } from "../catalog/capabilitySnapshotStore";
import type { CapabilityItem } from "../catalog/capabilitySources";
import {
  CAPABILITY_KIND,
  CAPABILITY_NOTICE,
  CAPABILITY_REASON,
  type CapabilityNotice,
  type CapabilityReason,
} from "../ref/constants";

export type CapabilityStatusLevel = "ok" | "warn" | "off";

export interface CapabilityStatus {
  level: CapabilityStatusLevel;
  /** level 为 off 时的原因。 */
  reason: CapabilityReason | null;
  /** 提醒 / 提示（MCP 故障、重连中、CLI 按需下载）。 */
  notice: CapabilityNotice | null;
  /** 包裹尾部的状态小图标；ok 时为 null。 */
  icon: CapabilityIconName | null;
  /** 当前条目（找不到时为 null）。 */
  item: CapabilityItem | null;
  /** MCP 工具所属的服务条目。 */
  server: CapabilityItem | null;
}

const OK: CapabilityStatus = {
  level: "ok",
  reason: null,
  notice: null,
  icon: null,
  item: null,
  server: null,
};

const WARN_NOTICES: ReadonlySet<CapabilityNotice> = new Set([
  CAPABILITY_NOTICE.MCP_FAULTED,
  CAPABILITY_NOTICE.MCP_BACKOFF,
]);

const LOCAL_KINDS: ReadonlySet<string> = new Set([
  CAPABILITY_KIND.MCP_SERVER,
  CAPABILITY_KIND.MCP_TOOL,
  CAPABILITY_KIND.CLI,
]);

function off(
  reason: CapabilityReason,
  icon: CapabilityIconName,
  item: CapabilityItem | null,
  server: CapabilityItem | null = null,
): CapabilityStatus {
  return { level: "off", reason, notice: null, icon, item, server };
}

function ofItem(item: CapabilityItem, offIcon: CapabilityIconName): CapabilityStatus {
  if (item.reason) return off(item.reason, offIcon, item);
  if (item.notice && WARN_NOTICES.has(item.notice)) {
    return { level: "warn", reason: null, notice: item.notice, icon: "unplug", item, server: null };
  }
  return { ...OK, notice: item.notice, item };
}

/** MCP 工具 target（`mcp__<server>__<tool>`）所属的服务条目。 */
export function serverItemOfTool(
  target: string,
  lookup: Pick<CapabilityLookup, "items">,
): CapabilityItem | null {
  const parsed = parseMcpToolName(target);
  if (!parsed) return null;
  const key = capabilityKey({ kind: CAPABILITY_KIND.MCP_SERVER, target: parsed.server });
  return lookup.items.get(key) ?? null;
}

function toolStatus(ref: CapabilityRef, lookup: CapabilityLookup): CapabilityStatus {
  const server = serverItemOfTool(ref.target, lookup);
  if (!server) return off(CAPABILITY_REASON.REMOVED, "circleAlert", null);
  if (server.reason) return off(server.reason, "triangleAlert", null, server);
  const tools = server.serverId ? lookup.toolsByServer[server.serverId] : undefined;
  const tool = tools?.find((entry) => entry.ref.target === ref.target) ?? null;
  // 工具还没加载时先跟随服务。
  if (tools && !tool) return off(CAPABILITY_REASON.REMOVED, "circleAlert", null, server);
  if (tool?.reason) return off(tool.reason, "circleAlert", tool, server);
  const serverState = ofItem(server, "triangleAlert");
  return { ...serverState, item: tool, server };
}

/**
 * @param localAllowed 输入框当前档位是否允许本地 MCP / CLI；null = 不按模式判定（已发气泡）。
 */
export function capabilityStatusOf(
  ref: CapabilityRef,
  lookup: CapabilityLookup,
  localAllowed: boolean | null,
): CapabilityStatus {
  if (localAllowed === false && LOCAL_KINDS.has(ref.kind)) {
    const item = lookup.items.get(capabilityKey(ref)) ?? null;
    return off(CAPABILITY_REASON.MODE_BLOCKED, "circleAlert", item);
  }
  if (!lookup.ready) return OK;
  if (ref.kind === CAPABILITY_KIND.MCP_TOOL) return toolStatus(ref, lookup);
  const item = lookup.items.get(capabilityKey(ref));
  if (!item) return off(CAPABILITY_REASON.REMOVED, "circleAlert", null);
  return ofItem(item, ref.kind === CAPABILITY_KIND.MCP_SERVER ? "triangleAlert" : "circleAlert");
}
