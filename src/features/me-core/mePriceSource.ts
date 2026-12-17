/** 价格的三种来源（Q-422，用户 12-15）：服务商列表、手填、未知（没定价）。随包价格表已删，没有「官网」。 */
export const ME_PRICE_SOURCE = {
  UPSTREAM: "upstream",
  MANUAL: "manual",
  UNKNOWN: "unknown",
} as const;
export type MePriceSource = (typeof ME_PRICE_SOURCE)[keyof typeof ME_PRICE_SOURCE];
