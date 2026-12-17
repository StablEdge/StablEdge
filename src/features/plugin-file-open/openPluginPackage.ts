/**
 * 应用内「打开」插件包的统一入口：交给安装审阅框（`PluginFileInstallHost`），
 * 与系统双击 `.seplugin`（`usePluginFileOpen`）进同一个队列，安装仍须用户确认。
 *
 * 产物卡片、对话里的文件链接、文件面板、`openChatFile` 等入口遇到插件包都走这里，
 * 不进编辑器。
 */
import { usePluginFileOpenStore } from "./pluginFileOpenStore";

/** 把插件包（绝对路径）排进安装审阅队列。 */
export function openPluginPackageForInstall(path: string): void {
  usePluginFileOpenStore.getState().enqueue([path]);
}
