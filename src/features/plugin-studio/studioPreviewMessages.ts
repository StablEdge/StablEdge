import type { StudioPreviewSession } from "../../generated/commands";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import type { PluginSurfaceLocaleBundle } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { STUDIO_PREVIEW_PLUGIN_ID } from "./studioPreviewConstants";

/**
 * 预览插件的包内词表。预览包没声明多语言时不调宿主，按宿主语言回空词表；声明了就按正式
 * 路径同一算法挑语言，再用保留 id 取词表（宿主对保留 id 只读当前有效预览的预览包，不查注册表），
 * 读失败回空词表。
 */
export function loadStudioPreviewMessages(
  preview: Pick<StudioPreviewSession, "i18n">,
  appLocale: string,
): Promise<PluginSurfaceLocaleBundle> {
  if (!preview.i18n) return Promise.resolve({ locale: appLocale, messages: {} });
  return loadPluginMessages({ pluginId: STUDIO_PREVIEW_PLUGIN_ID, i18n: preview.i18n }, appLocale);
}
