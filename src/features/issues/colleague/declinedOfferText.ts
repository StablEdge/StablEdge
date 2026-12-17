/**
 * 「我拒绝的」的显示换算（待办历史 F4）：派发人名字、行第二句、「再要一次」的草稿。纯函数，翻译由调用方传。
 */
import { DECLINED_OFFER_KEY } from "./declinedOfferConstants";
import type { DeclinedOffer } from "./declinedOffers";
import { DISPATCH_RECORD_KEY } from "./dispatchRecordConstants";

type Translate = (key: string, values?: Record<string, unknown>) => string;

/** 派发人显示名；取不到时写「同事」（和派出记录同一条文案）。 */
export function declinedPeerLabel(offer: Pick<DeclinedOffer, "assignerName">, t: Translate) {
  return offer.assignerName || t(DISPATCH_RECORD_KEY.peerUnknown);
}

/** 「张三 派来，我已拒绝：不是我负责的区域」；没写原因时只到「我已拒绝」。 */
export function declinedLine(offer: DeclinedOffer, t: Translate): string {
  const values = { name: declinedPeerLabel(offer, t), reason: offer.reason };
  return t(offer.reason ? DECLINED_OFFER_KEY.lineReason : DECLINED_OFFER_KEY.line, values);
}

/** 「再要一次」预填的草稿：只填进输入框，用户自己决定改不改、发不发。 */
export function askAgainDraft(offer: Pick<DeclinedOffer, "title">, t: Translate): string {
  return t(DECLINED_OFFER_KEY.draft, { title: offer.title });
}
