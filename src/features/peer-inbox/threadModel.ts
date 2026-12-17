/**
 * Agent 新建的对话记在自己身上的模型（Host `thread.meta.model_key`）在前端的落地。
 *
 * 认领首信的窗口可能不是发起方（跨项目由目标项目窗口认领，或任一窗口后台认领），它的
 * `modelByThread` 里未必有这条对话，按自己的默认值开跑就违背了用户在确认卡上的选择。所以
 * 认领时以对话自己记住的模型为准——前提是这个模型在本窗口的可用清单里；不在（已下线 / 清单
 * 没加载）就回落到原有逻辑并记 warn，不拿失效的 key 去开跑。
 *
 * 只直接写 `modelByThread`，不走 `setThreadModel`：后者会顺带改「最近使用」默认值，后台认领
 * 不该动用户的默认选择。
 */
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { useModelStore } from "../../stores/modelStore";

/** `key` 在本窗口可用模型里时原样返回，否则 null。 */
export function availableModelKey(key: string | null | undefined): string | null {
  const trimmed = key?.trim();
  if (!trimmed) return null;
  return useModelStore.getState().models.some((model) => model.key === trimmed) ? trimmed : null;
}

/**
 * 记下对话自己的思考强度（确认卡上选定）：只写 `effortByThread`，不动全局按模型的记忆。
 * 档位是否仍在该对话当前模型的菜单里由发送时的 `resolveThreadEffort` 判断，失效就回落。
 *
 * 同时把这条对话的深度思考开关钉为开：开关关着时 sidecar 下发 `thinking="disabled"`、不看强度，
 * 卡上选的强度就白选了；开关不能沿用发起对话 / 窗口默认的「关」。只写这条对话，不动全局默认。
 */
export function pinThreadEffort(threadId: string, effort: string | null | undefined): void {
  const trimmed = effort?.trim();
  if (!trimmed) return;
  useModelStore.setState((state) => ({
    effortByThread: { ...state.effortByThread, [threadId]: trimmed },
    thinkingByThread: { ...state.thinkingByThread, [threadId]: true },
  }));
}

/** 对话还没跑过任何一轮：此时对话自己记住的模型就是首信该用的模型。 */
function notStartedYet(threadId: string): boolean {
  const thread = useChatStore.getState().threads.find((item) => item.id === threadId);
  return !thread?.msgCount;
}

/**
 * 认领时采用对话自己记住的模型与思考强度。已经跑过的对话不覆盖——用户之后在这条对话里切过模型，
 * 以用户为准。返回是否采用。
 */
export function adoptThreadModel(
  threadId: string,
  rememberedKey: string | null | undefined,
  rememberedEffort?: string | null,
): boolean {
  if (!rememberedKey || !notStartedYet(threadId)) return false;
  pinThreadEffort(threadId, rememberedEffort);
  const key = availableModelKey(rememberedKey);
  if (!key) {
    logger.warn(
      "peer inbox: remembered model is not available in this window; using the window's choice",
      {
        threadId,
        modelKey: rememberedKey,
      },
    );
    return false;
  }
  useModelStore.setState((state) => ({
    modelByThread: { ...state.modelByThread, [threadId]: key },
  }));
  return true;
}
