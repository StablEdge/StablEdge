import { BUILD_CAPS } from "../../platform/buildFlavor";

/**
 * 是否隐藏只对团队有意义的设置页（导航里标了 `teamOnly` 的「派任务进来」「任务同步」）。
 *
 * 这里的「个人版」指开源、没有后端的独立 StablEdge Me，不是 `teamEdition=false` 的个人
 * 账号——个人账号照样要用 GitHub 接单和任务同步，不能裁掉。Me 没有 UB 服务，按能力位隐藏。
 */
export function isTeamOnlyHidden(): boolean {
  return !BUILD_CAPS.UB_SERVICES;
}
