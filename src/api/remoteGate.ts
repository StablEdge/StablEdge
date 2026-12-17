import { BUILD_CAPS } from "../platform/buildFlavor";

/**
 * 远端服务闸门（Me 第一段）：没有 UB / DAB 的形态（StablEdge Me）在发请求之前就拒绝，
 * 不碰网络、不走续期和登出链路。团队版两个能力位都开，这里永远放行，行为不变。
 *
 * 放在 `authManager.responseWithRetry` 入口，覆盖 apiClient 的 get/post/patch/del/upload/streamPost
 * 和 getAgent/postAgent/streamPostAgent。少数自带 token 的登录、企业准入直连请求不经这里，
 * 它们所在的入口在 Me 里已按能力位隐藏，整块剥离（D12）时一并去掉。
 */
export type RemoteService = "api" | "dab";

export class RemoteServiceDisabledError extends Error {
  override readonly name = "RemoteServiceDisabledError";

  constructor(readonly service: RemoteService) {
    super(`remote service "${service}" is not available in this build`);
  }
}

export function remoteServiceEnabled(service: RemoteService): boolean {
  return service === "dab" ? BUILD_CAPS.DAB_GATEWAY : BUILD_CAPS.UB_SERVICES;
}

export function assertRemoteServiceEnabled(service: RemoteService): void {
  if (!remoteServiceEnabled(service)) throw new RemoteServiceDisabledError(service);
}
