/**
 * LLM 节点流式请求的回调（团队版 `llmStream.ts` 与 Me 版 `llmLocal.ts` 共用）。
 * 单独成文件：`llmStream` 延迟导入 `llmLocal`，类型若仍从 `llmStream` 取会成环。
 */
export interface LlmStreamHooks {
  signal?: AbortSignal;
  onDelta: (content: string) => void;
  log: (level: "info" | "warn" | "error", message: string) => void;
}
