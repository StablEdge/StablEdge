import type { OfficeDirector } from "./officeDirector";
import { BUBBLE, translate, type ActorView, type Bubble } from "./officeDirectorTypes";
import { prefersReducedMotion } from "./roleMood";
import { RoleFace } from "./RoleFace";
import type { RoleAppearance } from "./roleAppearance";
import { useOfficePaint } from "./studioTheme";

/** 头顶气泡在角色画布右上方，场景单位。 */
const BUBBLE_DX = 0.62;
const BUBBLE_DY = -30;
const DOTS = [10, 20, 30];

export interface ActorCast {
  appearanceOf: (id: string) => RoleAppearance | undefined;
  nameOf: (id: string) => string;
  /** 负责人头上戴皇冠。 */
  crowned: (id: string) => boolean;
}

/** 一个人：按调度器给的样子画在 (`x`, `y`)，有气泡就画在头顶。 */
export function ActorFigure({
  appearance,
  view,
  x,
  y,
  crown = false,
}: {
  appearance: RoleAppearance;
  view: ActorView;
  x: number;
  y: number;
  crown?: boolean;
}) {
  const { outline } = useOfficePaint();
  const { look, size } = view;
  return (
    <>
      <RoleFace
        appearance={appearance}
        mood={look.mood}
        pose={look.pose}
        faint={look.faint}
        tablet={look.tablet}
        crown={crown}
        animated
        outlined
        frame={{ x, y, size, line: outline.strokeWidth }}
      />
      {view.bubble && <ActorBubble kind={view.bubble} x={x + size * BUBBLE_DX} y={y + BUBBLE_DY} />}
    </>
  );
}

/** 问话（虚线问号）、在回答（三个点）、派活（任务单）、收到（绿勾）。 */
function ActorBubble({ kind, x, y }: { kind: Bubble; x: number; y: number }) {
  const { color: c, outline } = useOfficePaint();
  const motion = !prefersReducedMotion();
  const talk = { fill: c.infoSoft, stroke: c.info, strokeWidth: 2.5 } as const;
  return (
    <g transform={`translate(${x} ${y})`}>
      {kind === BUBBLE.ASK && (
        <>
          <rect width={34} height={26} rx={9} {...talk} strokeDasharray="5 3" />
          <text x={17} y={19} textAnchor="middle" fontSize={17} fontWeight={800} fill={c.info}>
            ?
          </text>
        </>
      )}
      {kind === BUBBLE.REPLY && (
        <>
          <rect width={40} height={24} rx={9} {...talk} />
          {DOTS.map((cx, index) => (
            <circle key={cx} cx={cx} cy={12} r={2.6} fill={c.info}>
              {motion && (
                <animate
                  attributeName="opacity"
                  values="0.3;1;0.3"
                  dur="1.2s"
                  begin={`${index * 0.2}s`}
                  repeatCount="indefinite"
                />
              )}
            </circle>
          ))}
        </>
      )}
      {kind === BUBBLE.TASK && (
        <>
          <rect width={36} height={26} rx={6} fill={c.cloud} {...outline} />
          <rect x={6} y={6} width={24} height={4} rx={2} fill={c.code} />
          <rect x={6} y={14} width={16} height={4} rx={2} fill={c.paper} />
        </>
      )}
      {kind === BUBBLE.OK && (
        <>
          <circle cx={13} cy={13} r={13} fill={c.progress} {...outline} />
          <path
            d="M7 13l4 4l8 -9"
            fill="none"
            stroke={c.cloud}
            strokeWidth={3}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </g>
  );
}

/**
 * 不在座位上的人：站着、走着、在茶水间。画在场景最上层；走路时调度器直接改节点的 `transform`。
 * 点人和点他的工位一样，打开成员详情（负责人除外）。
 */
export function FloorActors({
  snapshot,
  director,
  cast,
  onOpen,
}: {
  snapshot: Readonly<Record<string, ActorView>>;
  director: OfficeDirector | null;
  cast: ActorCast;
  onOpen: (id: string) => void;
}) {
  return (
    <g aria-hidden>
      {Object.entries(snapshot).map(([id, view]) => {
        const appearance = cast.appearanceOf(id);
        if (view.seated || !appearance) return null;
        const crown = cast.crowned(id);
        return (
          <g
            key={id}
            ref={(node) => director?.bindNode(id, node)}
            transform={translate(view)}
            onClick={crown ? undefined : () => onOpen(id)}
            className={crown ? undefined : "cursor-pointer"}
          >
            <title>{cast.nameOf(id)}</title>
            <ActorFigure appearance={appearance} view={view} x={0} y={0} crown={crown} />
          </g>
        );
      })}
    </g>
  );
}
