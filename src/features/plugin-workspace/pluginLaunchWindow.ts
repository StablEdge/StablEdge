/**
 * workspace 的「主窗口」（manifest `contributions.windows[].launch`）：有主窗口的 workspace 点入口
 * 直接开窗，workspace 只作授权锚点，任何路径都不把它的页面渲染到侧栏或编辑区。
 * 判定规则（用户 11-14 定：外置窗口插件缺省不建面板）与实现见
 * `entities/knowledge-plugin/windowLaunch.ts`；这里再导出，features 内的调用方不必改引用。
 *
 * 只依赖无依赖的 entities 纯函数、不引 store：目录映射、store 守卫与入口分发共用，避免循环引用。
 */

export { launchWindowIdFromManifest } from "../../entities/knowledge-plugin/windowLaunch";

/** 判断 launch 所需的最小 definition 形状；`launchWindowId` 由目录映射填入。 */
export interface LaunchAwareWorkspace {
  pluginId: string;
  launchWindowId?: string | null;
}

/** 这个 workspace 是否「没有面板」：入口开主窗口，任何路径都不渲染。 */
export function isLaunchWindowWorkspace(definition: LaunchAwareWorkspace | null | undefined) {
  return Boolean(definition?.launchWindowId);
}
