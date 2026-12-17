/** 统一列表的组头 / 行图标：任务组借用状态图标，待接入画一个虚线圈（还不是任务）。 */
import { StatusGlyph } from "../IssueGlyphs";
import { GROUP_GLYPH_STATUS, type IssueListGroupKey } from "./constants";

/** 画布与 `IssueGlyphs` 同为 14×14，圈半径与描边同状态图标的空心圈。 */
const SIZE = 14;
const CENTER = 7;
const RING_R = 5.6;
const STROKE = 1.5;
const DASH = "2 1.6";

export function IntakeGlyph() {
  return (
    <svg
      aria-hidden
      width={SIZE}
      height={SIZE}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      className="shrink-0 text-fg-subtle"
    >
      <circle
        cx={CENTER}
        cy={CENTER}
        r={RING_R}
        fill="none"
        stroke="currentColor"
        strokeWidth={STROKE}
        strokeDasharray={DASH}
      />
    </svg>
  );
}

export function GroupGlyph({ group }: { group: IssueListGroupKey }) {
  const status = GROUP_GLYPH_STATUS[group];
  return status ? <StatusGlyph status={status} /> : <IntakeGlyph />;
}
