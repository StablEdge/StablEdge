import { useTaskBuilderStore } from "../task/builder/taskBuilderStore";
import { useTaskStore } from "../task/taskStore";
import { useChatStore } from "../../stores/chatStore";

/**
 * 聚合"用户是否有任务正在执行"：任意会话流式输出、手动触发的任务运行、
 * 任务 Builder 对话流。用于阻断式 UI（如强制更新弹窗）等待任务结束后
 * 再出现。图片创作暂无运行态，后续补充。
 *
 * 定时调度的任务运行（trigger === "schedule"）刻意排除：长期调度可能
 * 每分钟都在跑，等它们会让强制更新被无限推迟；调度任务在后台执行，
 * 弹窗阻断 UI 也不会中断它们。
 */
export function useHasActiveUserWork(): boolean {
  const chatBusy = useChatStore((state) => Object.keys(state.streamingByThread).length > 0);
  const taskBusy = useTaskStore((state) => state.manualRunningTaskIds.length > 0);
  const builderBusy = useTaskBuilderStore((state) => state.streaming);
  return chatBusy || taskBusy || builderBusy;
}
