/**
 * 兜底切换提示条上的「以后改用 Y」：用户点了才把这条对话的模型改成兜底模型 Y。
 *
 * sidecar 的兜底只在本轮生效（docs/0.4.4目标.md 任务十六「下一轮回到原模型」），不点就什么都不改。
 * 写法同 `peer-inbox/threadModel.ts`：只写 `modelByThread`，不走 `setThreadModel`，因为后者会顺带
 * 刷新全局「最近使用」，波及新标签和没钉住的对话。
 *
 * 思考强度：Y 菜单里有对话当前生效的档位就沿用，没有就按 `nearestOfferedEffort` 取最近一档，
 * 记进 `effortByThread`（只属于这条对话）；Y 没有档位时撤掉对话记录，交给 `resolveModelEffort`。
 * 之后用户在选择器里手动切回 X，`setThreadModel` 会照常覆盖这里写的模型和档位。
 */
import {
  isAuthorizedModelKey,
  resolveThreadModelKey,
  useModelStore,
} from "../../../stores/modelStore";
import {
  nearestOfferedEffort,
  resolveThreadEffort,
  withoutThreadEffort,
} from "../../../stores/threadEffort";

/** 把 `threadId` 的模型改成 `toModel`；`toModel` 不在当前可用清单里时不改并返回 false。 */
export function adoptFailoverModel(threadId: string, toModel: string): boolean {
  const target = toModel.trim();
  const state = useModelStore.getState();
  if (!threadId || !isAuthorizedModelKey(state.models, target)) return false;
  const currentModel = resolveThreadModelKey(state, threadId);
  const currentEffort = resolveThreadEffort(state, threadId, currentModel);
  const nextEffort = nearestOfferedEffort(state.models, target, currentEffort);
  useModelStore.setState((latest) => {
    const rest = withoutThreadEffort(latest.effortByThread, threadId);
    return {
      modelByThread: { ...latest.modelByThread, [threadId]: target },
      effortByThread: nextEffort ? { ...rest, [threadId]: nextEffort } : rest,
    };
  });
  return true;
}
