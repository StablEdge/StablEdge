/**
 * 添加代码托管账号表单里「主机 / 服务器地址」一栏的规则（Q-145）。
 *
 * GitHub、Gitee 绝大多数人用官方站点，选了平台就把官方主机填好。GitLab 大多部署在自己的服务器上：
 * 这一栏叫「服务器地址」，不预填，由用户填自己的地址（用官方的就填 gitlab.com）；
 * 「打开创建令牌页」的按钮上写出是哪台服务器，免得令牌生成到别处去。
 */
import type { ForgePlatform } from "../../../../generated/commands";

/** 首批平台，按下拉里的顺序；`host` 是选中时预填的主机，空串表示不预填。 */
export const FORGE_PLATFORM_HOSTS: ReadonlyArray<{ value: ForgePlatform; host: string }> = [
  { value: "github", host: "github.com" },
  { value: "gitlab", host: "" },
  { value: "gitee", host: "gitee.com" },
];

/** 表单打开时默认选中的平台。 */
export const FORGE_DEFAULT_PLATFORM: ForgePlatform = "github";

export function prefilledHost(platform: ForgePlatform): string {
  return FORGE_PLATFORM_HOSTS.find((entry) => entry.value === platform)?.host ?? "";
}

/**
 * 换平台后这一栏该是什么：用户自己填过的保留；还是上一个平台预填的值（或空着）就换成新平台的预填值。
 * 所以从 GitHub 换到 GitLab 会清空，不会把 github.com 带过去。
 */
export function hostAfterPlatformChange(
  previous: ForgePlatform,
  next: ForgePlatform,
  host: string,
): string {
  const untouched = !host.trim() || host === prefilledHost(previous);
  return untouched ? prefilledHost(next) : host;
}

/** 这个平台的账号通常连的是自建服务器：栏名用「服务器地址」，令牌页按钮写出服务器。 */
export function isServerAddressPlatform(platform: ForgePlatform): boolean {
  return platform === "gitlab";
}
