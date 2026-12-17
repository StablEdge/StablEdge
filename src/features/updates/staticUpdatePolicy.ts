/**
 * 静态更新策略（StablEdge Me）：没有 DAB，策略是和 latest.json 一起发布的
 * `update-policy.json`（先 stabledge.cn，再 GitHub 最新 Release）。是否有更新、是否低于最低版本都由客户端按本机版本算，换算成和 DAB 策略同一个
 * `UpdatePolicy`，后面的弹窗、只提示、强制更新逻辑不用分两套。
 *
 * 文件格式（schema 1）：
 *   { "schema": 1, "latest_version": "0.4.6", "min_version": "0.4.5",
 *     "update_mode": "in_app" | "notify", "release_notes": "…", "download_site_url": "https://…" }
 * 只有 latest_version 必填。下载在 `api/staticUpdatePolicy.ts`；读不到（404、断网、坏文件）就抛错，
 * 调用方按「没有策略」处理：后台检查不提示，更新照旧只看 latest.json。
 */
import { fetchStaticUpdatePolicyFile } from "../../api/staticUpdatePolicy";
import { getUpdatePolicy, type UpdatePolicy } from "../../api/updatePolicy";
import {
  ROLLOUT_PERCENT_FULL,
  STATIC_POLICY_DOWNLOAD_HOSTS,
  STATIC_UPDATE_POLICY_URLS,
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
} from "../../api/updatePolicyConstants";
import type { UpdateTarget } from "../../api/updateTarget";
import { compareSemver } from "../announcements/semver";

export type { UpdatePolicy };

/** 版本号只收「主.次.修订」加可选预发布后缀，其余按没给处理。 */
const VERSION_PATTERN = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

interface StaticPolicyFile {
  latest_version?: unknown;
  min_version?: unknown;
  update_mode?: unknown;
  release_notes?: unknown;
  download_site_url?: unknown;
}

function versionOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const version = value.trim();
  return VERSION_PATTERN.test(version) ? version : null;
}

/** 下载页只收 https，主机只认 STATIC_POLICY_DOWNLOAD_HOSTS；不合格按没给，用包内地址。 */
export function staticDownloadPageUrl(value: unknown): string {
  if (typeof value !== "string") return UPDATE_DOWNLOAD_PAGE_URL;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) {
      return UPDATE_DOWNLOAD_PAGE_URL;
    }
    return STATIC_POLICY_DOWNLOAD_HOSTS.includes(url.hostname.toLowerCase())
      ? url.toString()
      : UPDATE_DOWNLOAD_PAGE_URL;
  } catch {
    return UPDATE_DOWNLOAD_PAGE_URL;
  }
}

/** 把策略文件按本机版本换算成 `UpdatePolicy`。清单版本不高于本机时不提示、不降级。 */
export function staticPolicyFor(file: StaticPolicyFile, currentVersion: string): UpdatePolicy {
  const latestVersion = versionOrNull(file.latest_version);
  const minVersion = versionOrNull(file.min_version);
  const updateAvailable =
    latestVersion !== null && compareSemver(latestVersion, currentVersion) > 0;
  return {
    updateAvailable,
    latestVersion,
    // 低于最低版本才强制；没有更高的版本可装时不锁界面。
    forceUpdate:
      updateAvailable && minVersion !== null && compareSemver(currentVersion, minVersion) < 0,
    releaseNotes:
      typeof file.release_notes === "string" && file.release_notes.trim()
        ? file.release_notes
        : null,
    releaseImages: [],
    silentInstall: false,
    rolloutPercent: ROLLOUT_PERCENT_FULL,
    updateMode: file.update_mode === UPDATE_MODE.NOTIFY ? UPDATE_MODE.NOTIFY : UPDATE_MODE.IN_APP,
    downloadPageUrl: staticDownloadPageUrl(file.download_site_url),
  };
}

/**
 * 按顺序试各地址，第一个读到并解析成功的为准；连不上、非 2xx、坏文件都静默换下一个。
 * 全部失败才抛错（抛最后一个的错），由调用方记日志并按没有策略处理。
 */
export async function getStaticUpdatePolicy(
  urls: readonly string[],
  currentVersion: string,
): Promise<UpdatePolicy> {
  let lastError: unknown = new Error("no update policy url");
  for (const url of urls) {
    try {
      return staticPolicyFor(await fetchStaticUpdatePolicyFile(url), currentVersion);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

/** 按形态取更新策略：有静态策略地址（Me）读静态文件，否则问 DAB。 */
export function readUpdatePolicy(
  currentVersion: string,
  updateTarget: UpdateTarget,
): Promise<UpdatePolicy> {
  return STATIC_UPDATE_POLICY_URLS
    ? getStaticUpdatePolicy(STATIC_UPDATE_POLICY_URLS, currentVersion)
    : getUpdatePolicy(currentVersion, updateTarget);
}
