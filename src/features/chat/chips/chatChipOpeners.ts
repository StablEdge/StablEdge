/**
 * 各类包裹「打开」（双击 / Enter）的去向，只做调用层组合，路由判定留在各自模块：
 * - 文件：编辑器能打开的直接开成编辑器标签，打不开的交给 `openWith`（系统程序等）；
 * - 文件夹：在文件面板里定位并展开；
 * - 技能：跳到能力页 › 技能 › 该条目；功力包：跳到能力页 › 功力包；
 * - 插件 / MCP 服务 / MCP 工具 / CLI：跳到能力页对应条目（工具落到所属服务）；已卸载的插件不跳。
 */
import type { CapabilityRef } from "../../../entities/chat";
import { logger } from "../../../platform/log";
import { requestAbilityFocus } from "../../../stores/abilityFocusRequestStore";
import { requestMcpServerFocus } from "../../abilities/mcp/mcpFocusRequestStore";
import { parseMcpToolName } from "../../abilities/mcp/mcpView";
import { resolveWorkspacePath } from "../../../stores/workspacePath";
import { openChatFile } from "../../chat-peek/openFromChat";
import { revealInFilePanel } from "../../chat-workspace/revealInFilePanel";
import { openWith } from "../../open-with/openWith";
import { canOpenInApp } from "../../open-with/openChoices";

const OPEN_SOURCE = "chatPath";

export function openFileChip(filePath: string): void {
  const opening = canOpenInApp(filePath)
    ? openChatFile(filePath, { direct: true })
    : openWith({ path: resolveWorkspacePath(filePath), source: OPEN_SOURCE });
  void Promise.resolve(opening).catch((error: unknown) =>
    logger.warn("[chat-chip] 打开文件失败", filePath, error),
  );
}

export function revealFolderChip(folderPath: string): void {
  revealInFilePanel(resolveWorkspacePath(folderPath));
}

export function openSkillChip(skillName: string): void {
  requestAbilityFocus("skill", skillName);
}

/** 功力包：跳到能力页 › 功力包（`packId` 为空只落到该域）。 */
export function openPowerPackChip(packId: string): void {
  requestAbilityFocus("pack", packId);
}

/** 能力页的某个能力域（「/」菜单的空状态链接与「管理能力 ›」）。 */
export type AbilityDomainTarget = "pack" | "skill" | "plugin" | "mcp" | "cli" | "all";

export function openAbilityDomain(domain: AbilityDomainTarget): void {
  if (domain === "mcp") requestMcpServerFocus("");
  else requestAbilityFocus(domain, "");
}

/** @param missing 本机已经找不到这个能力（插件已卸载时不跳）。 */
export function openCapabilityRef(ref: Pick<CapabilityRef, "kind" | "target">, missing = false) {
  switch (ref.kind) {
    case "plugin":
      if (!missing) requestAbilityFocus("plugin", ref.target);
      return;
    case "mcp_server":
      requestMcpServerFocus(ref.target);
      return;
    case "mcp_tool":
      requestMcpServerFocus(parseMcpToolName(ref.target)?.server ?? "");
      return;
    case "cli":
      requestAbilityFocus("cli", ref.target);
  }
}
