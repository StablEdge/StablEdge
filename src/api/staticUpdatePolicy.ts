/**
 * 读静态更新策略文件 update-policy.json（StablEdge Me，挂在 GitHub 最新 Release 上）。网络边界：
 * 公开文件，不带任何鉴权头，不经 apiClient 的重试和 401 刷新。
 *
 * GitHub 的 latest/download 要跟两跳 302，最后返回的 Content-Type 是 application/octet-stream，
 * 所以不看 Content-Type，按正文解析。非 2xx、太大、不是 JSON 对象都抛错。
 */
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  STATIC_POLICY_MAX_BYTES,
  STATIC_POLICY_MAX_REDIRECTS,
  STATIC_POLICY_TIMEOUT_MS,
} from "./updatePolicyConstants";

export async function fetchStaticUpdatePolicyFile(url: string): Promise<Record<string, unknown>> {
  const response = await tauriFetch(url, {
    method: "GET",
    maxRedirections: STATIC_POLICY_MAX_REDIRECTS,
    connectTimeout: STATIC_POLICY_TIMEOUT_MS,
  });
  if (!response.ok) throw new Error(`update policy HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > STATIC_POLICY_MAX_BYTES) throw new Error("update policy too large");
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("update policy is not an object");
  }
  return parsed as Record<string, unknown>;
}
