/**
 * 「打开创建令牌页」（Q335）：按平台拼好预填了权限与名称的个人令牌创建地址，用户在浏览器里确认生成后
 * 再粘贴回来。权限与宿主校验常量一致（GitHub `repo` + `read:org`，GitLab `api`）。
 *
 * - GitHub：classic token 页 `https://<host>/settings/tokens/new?scopes=…&description=…`（GitHub Enterprise Server 同路径）；
 * - GitLab：`https://<host>/-/user_settings/personal_access_tokens?name=…&scopes=…`（GitLab 16.x 起的路径；
 *   更旧的自建实例用 `/-/profile/personal_access_tokens`，打开后会 404，用户手动进设置页即可）；
 * - Gitee 没有预填参数，打开令牌管理页。
 */
import type { ForgePlatform } from "../../../../generated/commands";

/** 令牌名称（平台里显示，便于用户识别是哪个应用在用）。 */
export const FORGE_TOKEN_NAME = "StablEdge";
export const GITHUB_TOKEN_SCOPES = ["repo", "read:org"] as const;
export const GITLAB_TOKEN_SCOPES = ["api"] as const;

/** 把用户填的主机规范成 `host[:port]`；带 `http://` 时保留明文协议（宿主另有确认）。 */
function origin(host: string): string | null {
  const raw = host.trim();
  if (!raw) return null;
  const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/**
 * 令牌页所在的服务器，写在按钮上给用户看（`host[:port]`，小写）；主机不合法时返回 `null`。
 * 与 `forgeTokenUrl` 用同一套规范化，按钮上写的和实际打开的是同一台。
 */
export function forgeTokenServer(host: string): string | null {
  const base = origin(host);
  return base ? new URL(base).host : null;
}

/** 预填好的令牌创建地址；主机不合法时返回 `null`（按钮置灰）。 */
export function forgeTokenUrl(platform: ForgePlatform, host: string): string | null {
  const base = origin(host);
  if (!base) return null;
  switch (platform) {
    case "github": {
      const query = new URLSearchParams({
        scopes: GITHUB_TOKEN_SCOPES.join(","),
        description: FORGE_TOKEN_NAME,
      });
      return `${base}/settings/tokens/new?${query.toString()}`;
    }
    case "gitlab": {
      const query = new URLSearchParams({
        name: FORGE_TOKEN_NAME,
        scopes: GITLAB_TOKEN_SCOPES.join(","),
      });
      return `${base}/-/user_settings/personal_access_tokens?${query.toString()}`;
    }
    case "gitee":
      return `${base}/profile/personal_access_tokens`;
  }
}

/** 设备码登录只对 github.com 开放（与宿主一致）。 */
export function supportsDeviceFlow(platform: ForgePlatform, host: string): boolean {
  return platform === "github" && origin(host) === "https://github.com";
}
