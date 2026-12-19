import { apiClient } from "./client";
import {
  POLICY_REVISION_PARAM,
  ROLLOUT_PERCENT_FULL,
  ROLLOUT_PERCENT_NONE,
  UPDATE_DOWNLOAD_PAGE_URL,
  UPDATE_MODE,
  type UpdateMode,
} from "./updatePolicyConstants";
import { resolveUpdateTarget, type UpdateTarget } from "./updateTarget";
import { BUILD_CAPS } from "../platform/buildFlavor";

export interface UpdatePolicy {
  updateAvailable: boolean;
  latestVersion: string | null;
  forceUpdate: boolean;
  releaseNotes: string | null;
  /** 更新亮点配图（灯箱轮播）；字段契约待与 DAB 对齐，缺省为空数组。 */
  releaseImages: string[];
  /** 这一版是否允许用户退出时静默安装；服务端没给或给的不是布尔值都按 false（只提示）。 */
  silentInstall: boolean;
  /** 自动更新的放量比例，0～100 的整数；服务端没给或给的不是数字按 100（不限）。 */
  rolloutPercent: number;
  /** 应用内安装还是只提示；服务端没给或给了不认识的值都按应用内安装。 */
  updateMode: UpdateMode;
  /**
   * 「去官网下载」的地址（DAB 0.4.7）：`download_site_url` → `download_page_url` → 包内常量，
   * 只收 https。按实例下发（国内实例 .cn、海外实例 .com），客户端不做地区判断。
   */
  downloadPageUrl: string;
}

interface UpdatePolicyResponse {
  update_available?: unknown;
  latest_version?: unknown;
  force_update?: unknown;
  release_notes?: unknown;
  release_images?: unknown;
  silent_install?: unknown;
  rollout_percent?: unknown;
  update_mode?: unknown;
  download_site_url?: unknown;
  download_page_url?: unknown;
}

const HTTPS_PREFIX = "https://";

function httpsUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const url = value.trim();
  return url.startsWith(HTTPS_PREFIX) ? url : null;
}

/** 下载页取值顺序（对齐稿 v2 §2）：站点地址 → 旧字段 → 包内常量。 */
export function resolveDownloadPageUrl(site: unknown, page: unknown): string {
  return httpsUrl(site) ?? httpsUrl(page) ?? UPDATE_DOWNLOAD_PAGE_URL;
}

function parseReleaseImages(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

/** 小数向下取整，越界的收回到 0～100；不是有限数字时按不限处理，和服务端还没有这个字段时一致。 */
function parseRolloutPercent(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return ROLLOUT_PERCENT_FULL;
  return Math.min(ROLLOUT_PERCENT_FULL, Math.max(ROLLOUT_PERCENT_NONE, Math.floor(value)));
}

/**
 * 读取管理端更新策略；安装包地址和签名仍由 Tauri updater manifest 提供。
 * `updateTarget` 由调用方用 `updateTarget.ts` 的 `updateTargetForApp` 算好，和清单请求用同一份。
 */
export async function getUpdatePolicy(
  currentVersion: string,
  updateTarget: UpdateTarget,
): Promise<UpdatePolicy> {
  const { target, arch, osVersion, revision } = updateTarget;
  const query = new URLSearchParams({
    current_version: currentVersion,
    target,
    arch,
  });
  if (osVersion) query.set("os_version", osVersion);
  if (revision !== undefined) query.set(POLICY_REVISION_PARAM, String(revision));

  const policyPath = `/api/v1/desktop/updates/policy?${query.toString()}`;
  const configuredEndpoint = import.meta.env.VITE_STABLEDGE_UPDATE_POLICY_ENDPOINT?.trim();
  // 没有 DAB 网关的形态（StablEdge Me）不向团队版服务问策略；调用方按「读不到策略」处理。
  if (!configuredEndpoint && !BUILD_CAPS.DAB_GATEWAY) {
    throw new Error("update policy unavailable in this build");
  }
  const response = configuredEndpoint
    ? await apiClient.getAgentAbsolute<UpdatePolicyResponse>(
        `${configuredEndpoint}${configuredEndpoint.includes("?") ? "&" : "?"}${query.toString()}`,
      )
    : await apiClient.getAgent<UpdatePolicyResponse>(policyPath);
  return {
    updateAvailable: response.update_available === true,
    latestVersion: typeof response.latest_version === "string" ? response.latest_version : null,
    forceUpdate: response.force_update === true,
    releaseNotes: typeof response.release_notes === "string" ? response.release_notes : null,
    releaseImages: parseReleaseImages(response.release_images),
    silentInstall: response.silent_install === true,
    rolloutPercent: parseRolloutPercent(response.rollout_percent),
    updateMode:
      response.update_mode === UPDATE_MODE.NOTIFY ? UPDATE_MODE.NOTIFY : UPDATE_MODE.IN_APP,
    downloadPageUrl: resolveDownloadPageUrl(response.download_site_url, response.download_page_url),
  };
}

export const updatePolicyTestUtils = { resolvePolicyTarget: resolveUpdateTarget };
