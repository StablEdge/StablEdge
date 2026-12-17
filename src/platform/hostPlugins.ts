/**
 * 本系统开不开放插件。前端所有「藏插件入口」的判断都问这里，以后开放只改这一处。
 *
 * 图形版在所有系统上都开放插件，Linux 也一样（用户 11-23 15:5x 更正「是 tui 不支持插件结构，不是 gui
 * 不支持插件」，12-04 18:05 再确认）。前端只在图形版里跑；不开放插件的只有 Linux 纯终端宿主，它没有前端。
 * 宿主那边是同一条规则（`src-tauri/src/plugin/availability.rs`）。
 * 这里管的是没装插件也会出现的入口：设置页、能力页的插件域和安装按钮、
 * 输入框能力选择器的插件面板、顶部搜索的插件栏、产物卡的「安装」。
 *
 * 提前开放（11-23 加的，只给内部试用的包；图形版开放以后在前端已不起作用）：出包时把
 * `VITE_STABLEDGE_PLUGINS_PREVIEW` 设成 `1`，这份构建在默认不开放的地方也开放。
 * 宿主编译时读的是同一个变量，所以两边一起开；正式渠道的包不带这个开关（出包脚本拒绝，
 * 宿主也不认）。变量由出包脚本在打包那一步设（`scripts/linux/build-packages-core.mjs`）。
 */
import { isLinuxHost } from "./hostPlatform";

/** 「提前开放」开关打开时的取值；别的值、没设都算没开。 */
const PREVIEW_ON = "1";

/** 这份构建有没有打开「提前开放插件」；`value` 不传读构建时的变量。 */
export function pluginsPreviewBuilt(
  value: string | undefined = import.meta.env.VITE_STABLEDGE_PLUGINS_PREVIEW,
): boolean {
  return value === PREVIEW_ON;
}

/** Linux 图形版开不开放插件（和宿主 `OPEN_BY_DEFAULT` 在 `gui` 构建下的结论一致）。 */
const LINUX_GUI_HAS_PLUGINS = true;

/** 本系统开不开放插件；`linux` 不传按本机判定，`preview` 不传按这份构建判定。 */
export function hostHasPlugins(
  linux: boolean = isLinuxHost(),
  preview: boolean = pluginsPreviewBuilt(),
): boolean {
  return !linux || LINUX_GUI_HAS_PLUGINS || preview;
}
