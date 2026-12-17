/**
 * 用户配置读写的串行队列。
 *
 * 宿主 `storage_user_config_save` 是整份覆盖写且没有写锁：两次并发保存在宿主侧
 * 的处理顺序不保证与发起顺序一致，后到的一方会把先到的一方整份盖掉。前端对
 * 用户配置的读取与写入（保存、迁移）都经这里排队，一次只放一个进宿主：
 * - 每次写入在轮到自己时才读宿主最新值做底稿，不拿调用方手里的旧快照覆盖；
 * - 读取不会与写入交错，晚返回的旧读结果不会盖掉刚保存成功的值。
 */

let chain: Promise<unknown> = Promise.resolve();
let pendingWrites = 0;

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const result = chain.then(task, task);
  chain = result.catch(() => undefined);
  return result;
}

export function enqueueConfigRead<T>(task: () => Promise<T>): Promise<T> {
  return enqueue(task);
}

export function enqueueConfigWrite<T>(task: () => Promise<T>): Promise<T> {
  pendingWrites += 1;
  return enqueue(async () => {
    try {
      return await task();
    } finally {
      pendingWrites -= 1;
    }
  });
}

/** 是否还有排队或在途的写入；`saving` 据此收尾，避免连续保存时中途闪回空闲。 */
export function hasPendingConfigWrites(): boolean {
  return pendingWrites > 0;
}

export function resetConfigWriteQueueForTest(): void {
  chain = Promise.resolve();
  pendingWrites = 0;
}
