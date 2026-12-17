import type { ReactNode } from "react";
import {
  STATUS_LINE_CLASS,
  STATUS_LINE_DETAIL_CLASS,
  STATUS_LINE_NAME_CLASS,
  STATUS_LINE_VERB_CLASS,
  STATUS_LINE_VERB_DANGER_CLASS,
  STATUS_LINE_VERB_STATIC_CLASS,
} from "../constants";

/** active：进行中，动词流光；settled：已结束，冻结成静态文字；danger：失败。 */
export type StatusLineVariant = "active" | "settled" | "danger";

const VERB_CLASS: Record<StatusLineVariant, string> = {
  active: STATUS_LINE_VERB_CLASS,
  settled: STATUS_LINE_VERB_STATIC_CLASS,
  danger: STATUS_LINE_VERB_DANGER_CLASS,
};

/**
 * 进行中状态的单行文字，字号与流光对齐"正在思考"：只有动词带流光，
 * 对象名（文件名等）常显不渐变，不加卡片边框。结束后沿用同一行版式、只换动词样式，
 * 条目在原地定格而不是换成另一种卡片。
 */
export function ShimmerStatusLine({
  verb,
  name,
  detail,
  variant = "active",
}: {
  verb: string;
  name?: ReactNode;
  detail?: ReactNode;
  variant?: StatusLineVariant;
}) {
  return (
    <div className={STATUS_LINE_CLASS}>
      <span className={VERB_CLASS[variant]}>{verb}</span>
      {name && <span className={STATUS_LINE_NAME_CLASS}>{name}</span>}
      {detail && <span className={STATUS_LINE_DETAIL_CLASS}>{detail}</span>}
    </div>
  );
}
