/**
 * 「已结束」里的「我拒绝的」行（待办历史 F4，界面稿 1 ④）：同事派来、我在接受之前拒绝了的任务。
 * 本机没有任务，行是一条只读记录，只在已结束页签和任务行按时间穿插（同派出记录，见
 * `dispatchRecordRows`）。纯函数，不碰 store 与 i18n。
 */
import { DECLINED_ROW_ID_PREFIX } from "../colleague/declinedOfferConstants";
import type { DeclinedOffer } from "../colleague/declinedOffers";
import { offerRow, type IssueListOfferRow } from "../colleague/pendingOffers";
import { UNKNOWN_PEER } from "./historyFacetConstants";

export interface DeclinedOfferRow {
  kind: "declined";
  /** `declined:<share_uuid>`。 */
  id: string;
  offer: DeclinedOffer;
  /** 我拒绝的时间。 */
  endedAt: number;
  /** 派发人名字；取不到时为 `UNKNOWN_PEER`（显示「同事」）。 */
  peer: string;
}

/** 我拒绝的派任务转成行，拒绝得晚的在前。 */
export function declinedRows(offers: readonly DeclinedOffer[]): DeclinedOfferRow[] {
  return offers
    .map((offer) => ({
      kind: "declined" as const,
      id: `${DECLINED_ROW_ID_PREFIX}${offer.shareUuid}`,
      offer,
      endedAt: offer.declinedAt,
      peer: offer.assignerName || UNKNOWN_PEER,
    }))
    .sort((a, b) => b.endedAt - a.endedAt);
}

/** 来源、类型列按「同事派来的任务」画：借待接受派任务的行形状（来源是同事，没有优先级与截止）。 */
export function declinedIssueLike(row: DeclinedOfferRow): IssueListOfferRow {
  const { offer } = row;
  return offerRow({
    shareUuid: offer.shareUuid,
    title: offer.title,
    assignerUuid: offer.assignerUuid,
    assignerName: offer.assignerName,
    createdAt: offer.createdAt,
  });
}
