/**
 * 「我拒绝的」（待办历史 F4，界面稿 1 ④、4 ④）：同事派给我、我在接受之前拒绝了的任务。本机没有
 * 为它建任务，只在「已结束」里留一条只读记录。纯函数，不碰 store 与 IPC。
 *
 * 数据和待接受的派任务同一份收件箱列表（`pendingOffersStore` 翻页读到的），按 `task.status` 筛：
 * declined 的就是我拒绝的（拒绝只能由接收方发起，收件箱里的接收方就是我）。被撤回的也留着，
 * 点开时说明「内容已过期或已被对方撤回」。不用 UB 的 `task_status` 过滤：整箱本来就要翻
 *（待接受的也在里面），再按状态多翻一趟反而多请求；老 UB 也照样能用。
 *
 * 建议的人：UB v0.1.269 起列表项带 `task.suggest_user{user_uuid, display_name}`；老 UB 只有
 * `suggest_user_uuid`，拿不到名字就不显示（不显示 uuid）。
 */
import type { ShareListItem } from "../../../generated/commands";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

export interface DeclinedOffer {
  shareUuid: string;
  /** 任务标题（UB 把任务标题存成转发标题）。 */
  title: string;
  assignerUuid: string;
  /** 派发人显示名；取不到为空串，界面写「同事」。 */
  assignerName: string;
  /** 派来的时间（毫秒）；解析不了为 0。 */
  createdAt: number;
  /** 我拒绝的时间（毫秒）：`task.status_at`，没有时退回派来的时间。 */
  declinedAt: number;
  /** 拒绝时写的原因；没写为空串。 */
  reason: string;
  /** 拒绝时建议的人的名字；没建议或取不到名字为空串。 */
  suggestName: string;
  /** 对方已撤回这条转发。 */
  revoked: boolean;
}

function timeMs(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

function byLatestDeclined(a: DeclinedOffer, b: DeclinedOffer): number {
  return b.declinedAt - a.declinedAt;
}

function declinedOf(item: ShareListItem): DeclinedOffer | null {
  const task = item.task;
  if (task?.status !== COLLEAGUE_TASK_STATUS.declined) return null;
  const createdAt = timeMs(item.created_at);
  return {
    shareUuid: item.share_uuid,
    title: item.title,
    assignerUuid: item.sender.user_uuid,
    assignerName: item.sender.display_name.trim(),
    createdAt,
    declinedAt: timeMs(task.status_at) || createdAt,
    reason: task.reason?.trim() ?? "",
    suggestName: task.suggest_user?.display_name.trim() ?? "",
    revoked: item.revoked,
  };
}

/** 收件箱列表里我拒绝的派任务，拒绝得晚的在前；翻页途中重复出现的同一条只留一次。 */
export function declinedOffersOf(items: readonly ShareListItem[]): DeclinedOffer[] {
  const found = new Map<string, DeclinedOffer>();
  for (const item of items) {
    if (found.has(item.share_uuid)) continue;
    const offer = declinedOf(item);
    if (offer) found.set(item.share_uuid, offer);
  }
  return [...found.values()].sort(byLatestDeclined);
}

/**
 * 只读了收件箱第一页时怎么算：第一页里的以第一页为准；之前知道、不在第一页里的原样留着，
 * 等下一次整箱翻页再核对（同 `pendingOffers.mergeFirstPage`）。
 */
export function mergeDeclinedFirstPage(
  known: readonly DeclinedOffer[],
  firstPage: readonly ShareListItem[],
): DeclinedOffer[] {
  const onPage = new Set(firstPage.map((item) => item.share_uuid));
  const beyond = known.filter((offer) => !onPage.has(offer.shareUuid));
  return [...declinedOffersOf(firstPage), ...beyond].sort(byLatestDeclined);
}
