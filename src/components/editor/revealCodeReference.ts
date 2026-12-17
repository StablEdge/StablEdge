/**
 * 引用 chip 点击回跳的统一入口：请求编辑器滚动/高亮目标行范围。
 *
 * 同时被聊天输入框的引用 chip 与已发送消息气泡里的引用 pill 调用，确保两处
 * 行为一致；放在编辑器域是因为回跳本质是编辑器状态编排。
 * 插件包（`.seplugin`）不进编辑器，交给安装审阅框；主题包（`.sdt`）交给主题导入审阅框。
 */
import { openPluginPackageForInstall } from "../../features/plugin-file-open/openPluginPackage";
import { isPluginPackagePath } from "../../features/plugin-file-open/pluginPackagePath";
import { openThemePackageForImport } from "../../features/theme/import/openThemePackage";
import { isThemePackagePath } from "../../platform/themePackageDrop";
import { useEditorStore } from "../../stores/editorStore";

export function revealCodeReference(absPath: string, startLine: number, endLine: number): void {
  if (!absPath) return;
  if (isPluginPackagePath(absPath)) {
    openPluginPackageForInstall(absPath);
    return;
  }
  if (isThemePackagePath(absPath)) {
    openThemePackageForImport(absPath);
    return;
  }
  useEditorStore.getState().revealRange(absPath, startLine, endLine);
}
