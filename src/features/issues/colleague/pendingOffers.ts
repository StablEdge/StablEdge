/**
 * 同事派给我、我还没接受的任务（Q-135 / 流程图 B1）。纯函数，不碰 store 与 IPC。
 *
 * 数据来自收件箱列表（box=inbox）：派任务的列表项带 `task`（api.md §4.1.5），状态是 pending 且
 * 没被撤回的就是「待接受」。派任务的接收方只能是一个人（§4.1.1），收件箱里的就是派给我的。
 * 这些任务在本机还没有待办（接受时宿主才建），所以单独成一种行放进「待接入」，不走 `IntakeItem`。
 *
 * 去重：老数据里同一条转发可能已经「加入待办」成了待接入（link = `stabledge://share/<uuid>`），
 * 那条待接入还在等处理时不再另列一行，件数也不重复算。
 *
 * 收件箱不止一页时怎么读见 `pendingOffersStore`；这里的 `mergeFirstPage` 只管「只读了第一页」时怎么算。
 */
import type { IntakeItem } from "../../../generated/commands";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import type { ShareListItem } from "../../../generated/commands";
import { COLLEAGUE_SOURCE } from "../intake/constants";
import { INTAKE_GROUP } from "../list/constants";
import type { IssueListRowBase } from "../list/rowTypes";
import { COLLEAGUE_TASK_STATUS } from "./taskActionConstants";

/** 派任务不带优先级，按「无」排。 */
const OFFER_ROW_NO_PRIORITY = 0;
const INTAKE_PENDING_STATE = "pending";

export interface PendingOffer {
  shareUuid: string;
  /** 任务标题（UB 把任务标题存成转发标题）。 */
  title: string;
  assignerUuid: string;
  /** 派发人显示名；取不到为空串，界面写「同事」。 */
  assignerName: string;
  /** 派出时间（毫秒）；解析不了为 0。 */
  createdAt: number;
}

/** 待办列表 / 看板里的第四种行：待接受的派任务，只在「待接入」组。 */
export interface IssueListOfferRow extends IssueListRowBase {
  kind: "offer";
  offer: PendingOffer;
}

function timeMs(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? 0 : ms;
}

function byWaitingLongest(a: PendingOffer, b: PendingOffer): number {
  return a.createdAt - b.createdAt;
}

/**
 * 收件箱列表里还在等我接受的派任务，等得最久的在前。同一条只留一次：翻页途中有新消息进来时，
 * 上一页的最后一条会在下一页再出现一次。
 */
export function pendingOffersOf(items: readonly ShareListItem[]): PendingOffer[] {
  const offers = new Map<string, PendingOffer>();
  for (const item of items) {
    if (item.task?.status !== COLLEAGUE_TASK_STATUS.pending || item.revoked) continue;
    if (offers.has(item.share_uuid)) continue;
    offers.set(item.share_uuid, {
      shareUuid: item.share_uuid,
      title: item.title,
      assignerUuid: item.sender.user_uuid,
      assignerName: item.sender.display_name,
      createdAt: timeMs(item.created_at),
    });
  }
  return [...offers.values()].sort(byWaitingLongest);
}

/**
 * 只读了收件箱第一页时怎么算（Q-157）：第一页里的以第一页为准（已接受、已拒绝、被撤回的就此消掉）；
 * 之前已经知道、但不在第一页里的（更早的，或刚被新消息挤到后面的）原样留着，等下一次整箱翻页再核对。
 */
export function mergeFirstPage(
  known: readonly PendingOffer[],
  firstPage: readonly ShareListItem[],
): PendingOffer[] {
  const onPage = new Set(firstPage.map((item) => item.share_uuid));
  const beyond = known.filter((offer) => !onPage.has(offer.shareUuid));
  return [...pendingOffersOf(firstPage), ...beyond].sort(byWaitingLongest);
}

/** 这条派任务在待接入里的链接（宿主 `collab/share/intake.rs` 的 `link`）。 */
export function offerDeeplink(shareUuid: string): string {
  return `${TEAM_SHARE.deeplinkPrefix}${shareUuid}`;
}

/** 去掉已经有一条待处理的待接入代表的派任务（见文件头「去重」）。 */
export function visibleOffers(
  offers: readonly PendingOffer[],
  intake: readonly IntakeItem[],
): PendingOffer[] {
  const covered = new Set(
    intake.filter((item) => item.state === INTAKE_PENDING_STATE).map((item) => item.link),
  );
  return offers.filter((offer) => !covered.has(offerDeeplink(offer.shareUuid)));
}

export function offerRow(offer: PendingOffer): IssueListOfferRow {
  return {
    kind: "offer",
    id: offer.shareUuid,
    title: offer.title,
    source: COLLEAGUE_SOURCE,
    groupKey: INTAKE_GROUP,
    priority: OFFER_ROW_NO_PRIORITY,
    // 截止时间在任务正文里，列表项不带；点开弹窗能看到。
    dueAt: null,
    createdAt: offer.createdAt,
    updatedAt: offer.createdAt,
    sourceLink: null,
    offer,
  };
}

/** 每位同事各有几条任务在等我接受（消息中心人员行的标签用，Q-139 / B10）。 */
export function offerCountByPeer(offers: readonly PendingOffer[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const offer of offers) {
    counts.set(offer.assignerUuid, (counts.get(offer.assignerUuid) ?? 0) + 1);
  }
  return counts;
}
