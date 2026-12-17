/**
 * 手机桥额外订阅的 store：预发送队列与对话安全档（宿主镜像）变了，对话摘要要重推。
 *
 * 从 `mobileBridge.ts` 拆出控制体积；返回的卸载函数展开并入桥的 `unlistens`。
 */
import type { UnlistenFn } from "../../platform/listen";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";

export function watchSummaryStores(flush: () => void): UnlistenFn[] {
  return [useQueuedMessageStore.subscribe(flush), useThreadSafetyStore.subscribe(flush)];
}
