import { requireAccountScopeToken } from "../../platform/accountScope";
import type {
  PluginPackResult,
  StudioPreviewSession,
  StudioValidationReport,
} from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";

export function validateStudioProject(): Promise<StudioValidationReport> {
  return invokeCmd(CMD.PLUGIN_STUDIO_VALIDATE, {});
}

export function packStudioProject(outputPath: string): Promise<PluginPackResult> {
  return invokeCmd(CMD.PLUGIN_STUDIO_PACK, { outputPath });
}

/** `localModeWorkers` 是用户在预览前勾选的本电脑模式 Worker id；空列表表示一个都不放行。 */
export function startStudioPreview(
  localModeWorkers: readonly string[],
): Promise<StudioPreviewSession> {
  return invokeCmd(CMD.PLUGIN_STUDIO_PREVIEW_START, { localModeWorkers: [...localModeWorkers] });
}

export function getStudioPreview(): Promise<StudioPreviewSession | null> {
  return invokeCmd(CMD.PLUGIN_STUDIO_PREVIEW_STATUS, {});
}

export function stopStudioPreview(): Promise<boolean> {
  return invokeCmd(CMD.PLUGIN_STUDIO_PREVIEW_STOP, {});
}

export function installStudioPreviewDev(): Promise<StudioPreviewSession> {
  return invokeCmd(CMD.PLUGIN_STUDIO_DEV_INSTALL, { scopeToken: requireAccountScopeToken() });
}
