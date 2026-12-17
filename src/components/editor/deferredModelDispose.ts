import { safeDisposeAll } from "./safeDispose";

/**
 * 对话卡片里的迷你 diff 卸载后，model 再保留这么久才释放。
 *
 * model 一创建，Monaco 的 TS 诊断和 diff 计算就会把请求发给 worker。卡片随滚动很快被卸载，
 * 立刻释放 model 的话，worker 回包时文件已经不在了：TS worker 抛
 * `Could not find source file: inmemory://model/N`，diff worker 抛 `no diff result available`。
 * 两者都是没人接的 Promise 拒绝，长对话里会刷满控制台。延迟释放让在途请求先跑完。
 * 时长取 Monaco diff 默认最长计算时间（5 秒）。
 */
export const MINI_MODEL_DISPOSE_GRACE_MS = 5_000;

type Disposable = { dispose: () => void; isDisposed?: () => boolean };

/** 在 {@link MINI_MODEL_DISPOSE_GRACE_MS} 之后释放 model；已被别处释放的跳过。 */
export function disposeModelsLater(models: Disposable[]): void {
  setTimeout(() => {
    safeDisposeAll(models.filter((model) => !model.isDisposed?.()));
  }, MINI_MODEL_DISPOSE_GRACE_MS);
}
