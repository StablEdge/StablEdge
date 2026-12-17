import { sidecarFetch } from "../../../../platform/sidecar";

/**
 * 模型请求记录开关（sidecar `/api/v1/diagnostics/llm-capture`）。
 *
 * 打开后 sidecar 把每次发往上游的完整请求按对话分目录写到 `directory`，每轮一份
 * `round-NNNN.json`，`index.json` 里记相邻轮的前缀变化与上游返回的缓存读写 token。
 * 只在当前进程有效，重启应用后回到关闭。
 */
export interface LlmCaptureState {
  enabled: boolean;
  /** 开发环境用环境变量强制打开时为 true，此时按钮关不掉记录。 */
  env_forced: boolean;
  directory: string;
}

const ENDPOINT = "/api/v1/diagnostics/llm-capture";

export function fetchLlmCapture(): Promise<LlmCaptureState> {
  return sidecarFetch<LlmCaptureState>(ENDPOINT);
}

export function setLlmCapture(enabled: boolean): Promise<LlmCaptureState> {
  return sidecarFetch<LlmCaptureState>(ENDPOINT, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
}
