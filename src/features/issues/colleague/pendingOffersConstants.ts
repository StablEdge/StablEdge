/** 「同事派来待接受的任务」读收件箱的方式与节奏（Q-135 / Q-157），见 `pendingOffersStore`。 */

/**
 * 重拉的两种读法：
 * - auto：先读第一页；收件箱不止一页、且离上次整箱翻页够久时，接着把后面的页都翻一遍。
 * - firstPage：只读第一页（刚接受 / 拒绝之后、任务有变化时用，不需要动更早的）。
 */
export const OFFER_REFRESH = { AUTO: "auto", FIRST_PAGE: "firstPage" } as const;
export type OfferRefreshMode = (typeof OFFER_REFRESH)[keyof typeof OFFER_REFRESH];

/** 整箱翻过一遍之后，这么久以内（毫秒）再重拉只读第一页，免得收件箱很长时每次都翻几十页。 */
export const OFFER_FULL_SCAN_INTERVAL_MS = 60_000;

/**
 * 整箱最多翻到第几页。只是保险：服务端给的总数不对时不至于翻个没完。
 * 一页 50 条，200 页是 1 万条收件，正常用不到。
 */
export const OFFER_FULL_SCAN_MAX_PAGE = 200;
