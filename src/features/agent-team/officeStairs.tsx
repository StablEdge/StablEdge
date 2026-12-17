import { STAIR_RISE, STAIR_RUN, STAIRS } from "./officeSceneLayout";
import { useOfficePaint } from "./studioTheme";

/** 斜梁比台阶下沿低这么多；斜梁、扶手的黑边和木色宽度。 */
const BEAM_DROP = 34;
const BEAM_FOOT = 30;
const BEAM = { edge: 12, wood: 7 };
const RAIL = { edge: 9, wood: 4.5 };
const BALUSTER_WIDTH = 2.5;
const TREAD_HEIGHT = 6;

/** 上下两层之间的楼梯，侧面看：台阶轮廓、浅色踏板、深色斜梁、扶手和栏杆。 */
export function OfficeStairs() {
  const { color: c, outline } = useOfficePaint();
  const [x0, y0] = STAIRS.top;
  const [x1, y1] = STAIRS.bottom;
  const { steps, railHeight } = STAIRS;
  const run = STAIR_RUN;
  const rise = STAIR_RISE;
  const stepIndexes = Array.from({ length: steps }, (_, index) => index);
  const profile = `M${x0} ${y0}${stepIndexes
    .map((index) => `H${x0 + run * (index + 1)}V${y0 + rise * (index + 1)}`)
    .join("")}H${x1 - BEAM_FOOT}L${x0} ${y0 + BEAM_DROP}Z`;
  const beam = `M${x0} ${y0 + BEAM_DROP}L${x1 - BEAM_FOOT} ${y1}`;
  const railY = (x: number) => y0 - railHeight + ((x - x0 - run / 2) * rise) / run;
  const balusters = stepIndexes
    .slice(2)
    .map((index) => {
      const x = x0 + run * (index + 0.5);
      return `M${x} ${y0 + rise * index - TREAD_HEIGHT / 2}V${railY(x)}`;
    })
    .join("");
  const posts = [
    [x0 + run * 1.5, y0 + rise],
    [x1 - run * 0.5, y0 + rise * (steps - 1)],
  ] as const;
  const rail = `M${posts[0][0]} ${railY(posts[0][0])}L${posts[1][0]} ${railY(posts[1][0])}`;
  const round = { fill: "none", strokeLinecap: "round" } as const;
  return (
    <g aria-hidden>
      <path d={profile} fill={c.wood} {...outline} />
      <path d={beam} {...round} stroke={c.ink} strokeWidth={BEAM.edge} />
      <path d={beam} {...round} stroke={c.woodDark} strokeWidth={BEAM.wood} />
      {stepIndexes.map((index) => (
        <rect
          key={index}
          x={x0 + run * index - 2}
          y={y0 + rise * index - TREAD_HEIGHT / 2}
          width={run + 4}
          height={TREAD_HEIGHT}
          rx={2}
          fill={c.tread}
          {...outline}
        />
      ))}
      <path d={balusters} stroke={c.ink} strokeWidth={BALUSTER_WIDTH} />
      <path d={rail} {...round} stroke={c.ink} strokeWidth={RAIL.edge} />
      <path d={rail} {...round} stroke={c.wood} strokeWidth={RAIL.wood} />
      {posts.map(([x, y]) => (
        <g key={x}>
          <rect
            x={x - 4}
            y={railY(x) - 6}
            width={8}
            height={y - railY(x) + 3}
            rx={2}
            fill={c.woodDark}
            {...outline}
          />
          <circle cx={x} cy={railY(x) - 8} r={5} fill={c.woodDark} {...outline} />
        </g>
      ))}
    </g>
  );
}
