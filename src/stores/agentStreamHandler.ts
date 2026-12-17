/**
 * P7-2 重构后的薄门面：保持原有导出名 / 类型 / 行为，实际事件处理逻辑
 * 拆到 `./streamHandlers/` 子模块。调用方（`sendActions`、测试）继续从
 * 本文件导入即可，无需感知子目录拆分。
 *
 * - `StreamContext` / `StreamLocalState`：流处理共享上下文。
 * - `createStreamLocalState`：每次 sendMessage 创建一份本地状态。
 * - `handleStreamEvent`：单条 SSE 事件入口，按类型分发到子 handler。
 * - `handleStreamEnd`：done / error 收尾，触发持久化与 streaming 状态清理。
 */
export {
  createStreamLocalState,
  handleStreamEvent,
  handleStreamEnd,
  type StreamContext,
  type StreamLocalState,
} from "./streamHandlers";
