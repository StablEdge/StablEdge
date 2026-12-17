/**
 * 功力包清单的共享快照：「/」菜单、输入框 chip 的悬停提示、发送展开、能力中心都读它。
 *
 * - 首次用到或超过 {@link PACK_SNAPSHOT_TTL_MS} 才重读，同一时刻只有一个请求在路上；读失败保持原值；
 * - 能力中心里改完（保存 / 删除 / 置顶 / 导入）调 {@link replacePowerPack} / {@link removePowerPack}
 *   就地更新，不必整表重读；
 * - 发送展开用 {@link ensurePowerPacksFresh} 强制读一次，保证用的是最新成员。
 */
import { useEffect } from "react";
import { create } from "zustand";
import { logger } from "../../../platform/log";
import { listPowerPacks, type PowerPack } from "../../../platform/powerPack";
import { PACK_SNAPSHOT_TTL_MS } from "./constants";

export interface PowerPackSnapshot {
  packs: PowerPack[];
  /** 最近一次读取完成的时刻；null = 还没读过（或读失败）。 */
  loadedAt: number | null;
}

const EMPTY: PowerPackSnapshot = { packs: [], loadedAt: null };

export const usePowerPackStore = create<PowerPackSnapshot>(() => EMPTY);

let inflight: Promise<void> | null = null;

function load(): Promise<void> {
  if (inflight) return inflight;
  inflight = listPowerPacks()
    .then(
      (packs) => usePowerPackStore.setState({ packs, loadedAt: Date.now() }),
      (error: unknown) => logger.warn("[power-pack] list failed", { error: String(error) }),
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** 没读过或已过期时重读；并发调用共用同一个请求。 */
export function ensurePowerPacks(now: number = Date.now()): Promise<void> {
  const { loadedAt } = usePowerPackStore.getState();
  if (loadedAt !== null && now - loadedAt < PACK_SNAPSHOT_TTL_MS) return Promise.resolve();
  return load();
}

/** 不看有效期，重读一次（发送前、能力中心打开时）。 */
export function ensurePowerPacksFresh(): Promise<void> {
  return load();
}

/** 置顶在前、最近改动在前、再按名字：与宿主 `list_packs` 同序。 */
function sortPacks(packs: PowerPack[]): PowerPack[] {
  return [...packs].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      b.updatedAt - a.updatedAt ||
      a.name.localeCompare(b.name),
  );
}

/** 保存 / 置顶 / 导入后就地替换（没有就追加）。 */
export function replacePowerPack(pack: PowerPack): void {
  usePowerPackStore.setState((state) => ({
    packs: sortPacks([...state.packs.filter((item) => item.packId !== pack.packId), pack]),
  }));
}

export function removePowerPack(packId: string): void {
  usePowerPackStore.setState((state) => ({
    packs: state.packs.filter((item) => item.packId !== packId),
  }));
}

export function findPowerPack(packId: string): PowerPack | undefined {
  return usePowerPackStore.getState().packs.find((pack) => pack.packId === packId);
}

/** 测试用：清空快照与在途请求。 */
export function resetPowerPackStore(): void {
  inflight = null;
  usePowerPackStore.setState(EMPTY, true);
}

/** 订阅清单（首次用到时触发读取）。 */
export function usePowerPacks(enabled = true): PowerPack[] {
  const packs = usePowerPackStore((state) => state.packs);
  useEffect(() => {
    if (enabled) void ensurePowerPacks();
  }, [enabled]);
  return packs;
}
