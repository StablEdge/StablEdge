/**
 * 启动崩溃保护（方案 4.5）的计数器：套用主题时「上膛」，10 秒内没出事（或正常关窗）就退膛并清零；
 * 下次启动发现还在膛上，说明上次套完主题没多久界面就崩了，记一次。连续两次之后，第三次启动
 * `evaluate()` 返回 true，由调用方先退回官方外观再提示用户。
 *
 * 账号主题与设备级登录页主题各用一个实例，存储由调用方给（账号作用域 / 设备级）。
 */

export const CRASH_GUARD_WINDOW_MS = 10_000;
export const CRASH_GUARD_TRIP_AFTER = 2;

export interface CrashGuardStorage {
  get(): string | null;
  set(value: string): void;
  remove(): void;
}

interface GuardRecord {
  armedAt: number | null;
  count: number;
}

export interface CrashGuardOptions {
  windowMs?: number;
  tripAfter?: number;
  now?: () => number;
  /** 正常关窗时退膛；默认挂 `pagehide`。 */
  onPageHide?: (listener: () => void) => void;
}

export interface CrashGuard {
  /** 启动时调一次：上次没退膛就记一次崩溃；达到次数返回 true 并清零。 */
  evaluate(): boolean;
  /** 套用了主题：上膛，`windowMs` 后自动退膛。 */
  arm(): void;
  /** 没套主题或正常退出：退膛并清零。 */
  disarm(): void;
}

function readRecord(storage: CrashGuardStorage): GuardRecord {
  try {
    const raw = storage.get();
    const value = raw ? (JSON.parse(raw) as Partial<GuardRecord>) : null;
    return {
      armedAt: typeof value?.armedAt === "number" ? value.armedAt : null,
      count: typeof value?.count === "number" && value.count > 0 ? Math.floor(value.count) : 0,
    };
  } catch {
    return { armedAt: null, count: 0 };
  }
}

function writeRecord(storage: CrashGuardStorage, record: GuardRecord): void {
  try {
    if (record.armedAt === null && record.count === 0) storage.remove();
    else storage.set(JSON.stringify(record));
  } catch {
    // 存储不可用：保护失效，不影响主流程。
  }
}

function defaultOnPageHide(listener: () => void): void {
  globalThis.window?.addEventListener?.("pagehide", listener);
}

export function createCrashGuard(
  storage: CrashGuardStorage,
  options: CrashGuardOptions = {},
): CrashGuard {
  const windowMs = options.windowMs ?? CRASH_GUARD_WINDOW_MS;
  const tripAfter = options.tripAfter ?? CRASH_GUARD_TRIP_AFTER;
  const now = options.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pageHideHooked = false;

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const disarm = () => {
    clearTimer();
    writeRecord(storage, { armedAt: null, count: 0 });
  };

  return {
    evaluate() {
      const record = readRecord(storage);
      if (record.armedAt === null) return false;
      const count = record.count + 1;
      if (count >= tripAfter) {
        writeRecord(storage, { armedAt: null, count: 0 });
        return true;
      }
      writeRecord(storage, { armedAt: null, count });
      return false;
    },
    arm() {
      clearTimer();
      writeRecord(storage, { armedAt: now(), count: readRecord(storage).count });
      timer = setTimeout(disarm, windowMs);
      if (!pageHideHooked) {
        pageHideHooked = true;
        (options.onPageHide ?? defaultOnPageHide)(() => {
          if (timer !== null) disarm();
        });
      }
    },
    disarm,
  };
}
