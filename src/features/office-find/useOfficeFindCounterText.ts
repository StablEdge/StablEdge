import { useTranslation } from "react-i18next";

/** 计数：还没输入为 null；没有命中为 "none"；current 从 1 起，0 表示还没定到某一个。 */
export type OfficeFindCounter =
  | { current: number; total: number; truncated: boolean }
  | "none"
  | null;

/** 查找条计数位置显示的文字（text）和读屏播报的文字（live）。 */
export function useOfficeFindCounterText(counter: OfficeFindCounter, compact: boolean) {
  const { t } = useTranslation("editor");
  if (counter === null) return { text: "", live: "" };
  if (counter === "none") {
    const none = t("office.find.noMatches");
    return { text: none, live: none };
  }
  const { current, total, truncated } = counter;
  const values = { current, total };
  const live = t(truncated ? "office.find.countLiveTruncated" : "office.find.countLive", values);
  if (compact) {
    const key = truncated ? "office.find.countCompactTruncated" : "office.find.countCompact";
    return { text: t(key, values), live };
  }
  if (current < 1) {
    const key = truncated ? "office.find.totalTruncated" : "office.find.total";
    return { text: t(key, values), live };
  }
  const key = truncated ? "office.find.countTruncated" : "office.find.count";
  return { text: t(key, values), live };
}
