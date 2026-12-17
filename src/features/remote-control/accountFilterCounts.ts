/**
 * 筛选行上的三个数（unslop 稿 11-07，Q390）：直接数网格里会显示的卡片，数字和网格对得上。
 *
 * - 全部 = 手机卡（读到手机状态时才显示）+ 全部渠道卡；
 * - 要处理 = `needsAction`：断开（缺凭据 / 登录失效 / 连不上）+ 未配完；待放行不算，
 *   它在卡片底部有「去放行」，不是故障。总开关关着时所有卡都是「已暂停」，要处理为 0；
 * - 已停用 = `enabled === false` 的渠道卡。
 * 「要处理 / 已停用」筛选下网格只列渠道卡，不列手机卡。
 */
import type { AccountHealthContext } from "./accountHealth";
import { filterAccounts, type AccountFilter } from "./RemoteControlAccountGrid";

export type AccountFilterCounts = Record<AccountFilter, number>;

export function accountFilterCounts(
  context: AccountHealthContext,
  mobileCard: boolean,
): AccountFilterCounts {
  return {
    all: filterAccounts("all", context).length + (mobileCard ? 1 : 0),
    issue: filterAccounts("issue", context).length,
    off: filterAccounts("off", context).length,
  };
}

/** 哪些筛选项要出现：「全部」一直在；另外两个有数才出现，正选着的那个即使变成 0 也留着。 */
export function visibleFilters(
  counts: AccountFilterCounts,
  current: AccountFilter,
): AccountFilter[] {
  return (["all", "issue", "off"] as const).filter(
    (id) => id === "all" || id === current || counts[id] > 0,
  );
}
