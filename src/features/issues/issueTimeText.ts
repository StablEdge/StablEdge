/** 把 `issueTime` 的描述对象翻成界面文字。 */
import type { TFunction } from "i18next";
import type { IssueTimeLabel } from "./issueTime";

export function issueTimeText(label: IssueTimeLabel, t: TFunction<"pages">): string {
  switch (label.kind) {
    case "none":
      return t("issues.time.none");
    case "today":
      return t("issues.time.today", { time: label.time });
    case "tomorrow":
      return t("issues.time.tomorrow", { time: label.time });
    case "yesterday":
      return t("issues.time.yesterday");
    case "inDays":
      return t("issues.time.inDays", { count: label.days });
    case "overdue":
      return t("issues.time.overdue", { count: label.days });
    case "date":
      return label.text;
  }
}
