/**
 * 外部任务折叠（Q332）：公开仓库里 external 发起人、且不在提醒名单（`notifyWatch`，按 GitHub
 * 数字 id）里的待接入单，宿主读时标 `notifyQuiet`，并给出折叠掉的待接入件数 `quietPendingCount`。
 * 折叠的单不进「待办」角标、不弹通知，只在列表/看板的「已折叠」子段和快捷面板的「另有 N 条」里出现。
 *
 * 两个字段在 Rust 源头是 `#[specta(optional)]`，`src/generated/commands.ts` 要等维护者跑
 * `codegen:commands` 才有；在那之前按可选字段读（同 `actorTrust.ts`）。
 */
import type { IntakeItem, IntakeListing } from "../../../generated/commands";

type WithNotifyQuiet = { notifyQuiet?: unknown };
type WithQuietPending = { quietPendingCount?: unknown };

/** 这条单是否被折叠；字段缺失按不折叠处理（与宿主缺省一致）。 */
export function isNotifyQuiet(item: IntakeItem): boolean {
  return (item as WithNotifyQuiet).notifyQuiet === true;
}

/** 被折叠的待接入件数；字段缺失或非法按 0。 */
export function quietPendingOf(listing: IntakeListing | null | undefined): number {
  const value = (listing as WithQuietPending | null | undefined)?.quietPendingCount;
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : 0;
}

/** 要提醒我的待接入件数：宿主 `pendingCount` 扣掉折叠的。 */
export function notifyPendingCount(listing: IntakeListing | null | undefined): number {
  if (!listing) return 0;
  return Math.max(0, listing.pendingCount - quietPendingOf(listing));
}
