import type { AppUpdate } from "../../platform/hostUpdate";

/**
 * 本窗口当前持有的 updater 句柄，只给前台「下载并安装」用。
 * 句柄不可序列化，不进 zustand；同一时刻只留一个。
 * 后台下载的安装包不在句柄上：它由宿主下载并落盘，界面只记版本号（`readyVersion`）。
 * Linux 上这里放的是宿主给的 `HostUpdate`（只有版本和修订号，不是更新插件的句柄）。
 */
let pendingUpdate: AppUpdate | null = null;

export function getPendingUpdate(): AppUpdate | null {
  return pendingUpdate;
}

export function setPendingUpdate(update: AppUpdate | null): void {
  pendingUpdate = update;
}

/** 释放一个不再使用的句柄；失败不覆盖真正的检查 / 安装结果。 */
export async function closeUpdateHandle(update: AppUpdate | null): Promise<void> {
  if (!update) return;
  try {
    await update.close();
  } catch {
    // rid 释放属于 best-effort。
  }
}

/** 丢弃当前句柄：先摘下再释放，释放期间新的检查结果可以直接写入。 */
export async function closePendingUpdate(): Promise<void> {
  const update = pendingUpdate;
  pendingUpdate = null;
  await closeUpdateHandle(update);
}
