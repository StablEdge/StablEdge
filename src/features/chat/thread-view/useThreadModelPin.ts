import { useEffect } from "react";
import { useModelStore } from "../../../stores/modelStore";

/**
 * 对话一进入视图就把当时的默认模型 / 思考开关钉住：之后在别的标签里切换只改
 * 默认值，不会顺着回退链改掉这条对话。子代理线程只读，不钉。从 ChatThreadView 抽出。
 */
export function useThreadModelPin(threadId: string | null, readOnly: boolean): void {
  const ensureThreadPinned = useModelStore((s) => s.ensureThreadPinned);
  const modelCatalogStatus = useModelStore((s) => s.catalogStatus);
  useEffect(() => {
    if (!threadId || readOnly || modelCatalogStatus !== "ready") return;
    ensureThreadPinned(threadId);
  }, [ensureThreadPinned, modelCatalogStatus, readOnly, threadId]);
}
