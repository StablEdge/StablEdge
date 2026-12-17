/**
 * 列表重读的合并调度：事件触发走去抖（`schedule`），显式调用立即发（`run`）；同一时刻只有一个
 * 请求在飞，飞行期间再来的触发合并成飞完后的一次补发。
 *
 * 为什么要合并：宿主每次重读都要新开一次 user.db，而启停一个服务器会连发好几条状态 / 目录事件，
 * 不合并就是好几次串行开库，等锁时页面要卡很久。补发而不是丢弃：飞行中的那次可能读到事件之前的
 * 数据。
 */
export interface CoalescedReload {
  /** 去抖触发：窗口内的多次只算一次，窗口从最后一次触发算起。 */
  schedule: () => void;
  /** 立即触发；已有请求在飞时排到它之后补发一次，返回补发那次的 Promise。 */
  run: () => Promise<void>;
  /** 卸载时清掉还没到点的去抖。 */
  cancel: () => void;
}

/** `task` 自己处理错误、不应 reject（去抖触发没有调用方可以接住）。 */
export function createCoalescedReload(
  task: () => Promise<void>,
  debounceMs: number,
): CoalescedReload {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: Promise<void> | null = null;
  let queued: Promise<void> | null = null;

  const cancel = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const start = (): Promise<void> => {
    const current = task().finally(() => {
      if (inflight === current) inflight = null;
    });
    inflight = current;
    return current;
  };

  const run = (): Promise<void> => {
    // 显式触发晚于所有已排队的去抖触发，覆盖它们。
    cancel();
    if (queued !== null) return queued;
    if (inflight === null) return start();
    const next = () => {
      queued = null;
      return start();
    };
    queued = inflight.then(next, next);
    return queued;
  };

  const schedule = () => {
    cancel();
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, debounceMs);
  };

  return { schedule, run, cancel };
}
