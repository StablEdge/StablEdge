import { PROP_PATHS } from "./roleFaceParts";
import { ROLE_MOOD, type RoleMood } from "./roleMood";
import { useStudioTheme, type FaceStyle } from "./studioTheme";

/**
 * 表情包的小道具，画在角色周围、可以超出 100×100 画布。
 * 描边一律用 `ink`（场景统一线宽换算到角色画布后的粗细），缩放过的道具再除以缩放倍数，
 * 这样放进场景后道具和其他物件一样粗。拿在手里的道具跟着 `hand`（拿东西那只手的位置）走。
 */
export const PROP_INK = 3.5;
const DEFAULT_HAND = [82, 84] as const;
const FISH_SCALE = 2.2;
const STAR_SCALE = 2.4;
const QUESTION_SCALE = 1.6;
const SPARKS = [
  { x: 86, y: -6, scale: 2.8, begin: "0s" },
  { x: 20, y: -12, scale: 2, begin: "0.5s" },
];
const STARS = [0, 120, 240];

type Point = readonly [number, number];

function Loop({ attribute, values, dur, begin }: LoopProps) {
  return (
    <animate
      attributeName={attribute}
      values={values}
      dur={dur}
      begin={begin}
      repeatCount="indefinite"
    />
  );
}

interface LoopProps {
  attribute: string;
  values: string;
  dur: string;
  begin?: string;
}

function Drift({ values, dur, begin }: { values: string; dur: string; begin?: string }) {
  return (
    <animateTransform
      attributeName="transform"
      type="translate"
      additive="sum"
      values={values}
      dur={dur}
      begin={begin}
      repeatCount="indefinite"
    />
  );
}

function Swing({ values, dur }: { values: string; dur: string }) {
  return (
    <animateTransform
      attributeName="transform"
      type="rotate"
      additive="sum"
      values={values}
      dur={dur}
      repeatCount="indefinite"
    />
  );
}

/** 一条鱼，鱼头朝右，中心在原点。办公室的鱼缸和屏保也用它。 */
export function Fish({
  face,
  body,
  fin,
  width = 2,
}: {
  face: FaceStyle;
  body: string;
  fin: string;
  width?: number;
}) {
  const outline = { stroke: face.ink, strokeWidth: width, strokeLinejoin: "round" } as const;
  return (
    <g>
      <path d={PROP_PATHS.fishTail} fill={fin} {...outline} />
      <path d={PROP_PATHS.fishBody} fill={body} {...outline} />
      <path d={PROP_PATHS.fishStripe} fill="none" stroke={fin} strokeWidth={width} />
      <circle cx={7} cy={-2} r={1.8} fill={face.ink} />
    </g>
  );
}

export function MoodProps({
  mood,
  animated,
  ink = PROP_INK,
  hand = DEFAULT_HAND,
}: {
  mood: RoleMood;
  animated: boolean;
  ink?: number;
  hand?: Point;
}) {
  const { face, office } = useStudioTheme();
  const line = { stroke: face.ink, strokeWidth: ink, strokeLinejoin: "round" } as const;
  const [hx, hy] = hand;
  switch (mood) {
    case ROLE_MOOD.THINKING:
      return (
        <g>
          <circle cx={84} cy={12} r={5} fill={face.white} {...line} />
          <rect x={84} y={-36} width={46} height={36} rx={11} fill={face.white} {...line} />
          <g transform={`translate(107 -20) scale(${QUESTION_SCALE})`}>
            <path
              d={PROP_PATHS.question}
              fill="none"
              stroke={face.ink}
              strokeWidth={ink / QUESTION_SCALE}
              strokeLinecap="round"
            >
              {animated && <Loop attribute="opacity" values="1;0.3;1" dur="1.6s" />}
            </path>
            <circle cy={6} r={1.5} fill={face.ink} />
          </g>
        </g>
      );
    case ROLE_MOOD.FOCUSED:
      return (
        <g transform="translate(86 24)">
          <path d={PROP_PATHS.drop} fill={face.sweat} {...line}>
            {animated && <Loop attribute="opacity" values="0;1;1;0" dur="1.4s" />}
          </path>
          {animated && <Drift values="0 -4;0 8" dur="1.4s" />}
        </g>
      );
    case ROLE_MOOD.ALMOST:
      return (
        <g>
          {SPARKS.map((spark) => (
            <g
              key={spark.begin}
              transform={`translate(${spark.x} ${spark.y}) scale(${spark.scale})`}
            >
              <path
                d={PROP_PATHS.spark}
                fill={face.spark}
                {...line}
                strokeWidth={ink / spark.scale}
              >
                {animated && (
                  <Loop attribute="opacity" values="1;0.2;1" dur="1.2s" begin={spark.begin} />
                )}
              </path>
            </g>
          ))}
        </g>
      );
    case ROLE_MOOD.QUEUED:
      return (
        <g transform="translate(90 10)">
          <circle r={9} fill={office.colors.warning} {...line} />
          <rect x={-1.5} y={-6} width={3} height={7} rx={1.5} fill={face.white} />
          <circle cy={4} r={1.6} fill={face.white} />
          {animated && <Drift values="0 0;0 -3;0 0" dur="0.8s" />}
        </g>
      );
    case ROLE_MOOD.DRINK:
      return (
        <g transform={`translate(${hx + 2} ${hy - 10}) rotate(-18)`}>
          {animated && <Swing values="0;-22;-22;0;0" dur="2.4s" />}
          <path d={PROP_PATHS.cup} fill={face.white} {...line} />
          <path d={PROP_PATHS.cupWater} fill={face.water} />
          <path d={PROP_PATHS.cupBand} fill="none" stroke={face.water} strokeWidth={2} />
        </g>
      );
    case ROLE_MOOD.FISH:
      return (
        <g transform={`translate(${hx - 2} ${hy - 2}) rotate(-15) scale(${FISH_SCALE})`}>
          {animated && <Swing values="-14;14;-14" dur="0.7s" />}
          <Fish face={face} body={face.fish} fin={face.fishFin} width={ink / FISH_SCALE} />
        </g>
      );
    case ROLE_MOOD.PHONE: {
      const glow = office.colors;
      return (
        <g transform={`translate(${hx + 3} ${hy - 13}) rotate(-12)`}>
          <rect x={-7} y={-12} width={14} height={24} rx={3} fill={face.ink} {...line} />
          <rect x={-5} y={-9} width={10} height={17} rx={1.5} fill={glow.sky}>
            {animated && (
              <Loop
                attribute="fill"
                values={`${glow.sky};${glow.screenQueued};${glow.canvas};${glow.sky}`}
                dur="2.4s"
              />
            )}
          </rect>
        </g>
      );
    }
    default:
      return null;
  }
}

/** 晕倒时头上转圈的三颗星。 */
export function DizzyStars({ ink, animated }: { ink: number; animated: boolean }) {
  const { face } = useStudioTheme();
  return (
    <g transform="translate(8 16)">
      {STARS.map((angle) => (
        <g key={angle} transform={`rotate(${angle})`}>
          {animated && <Swing values="0;360" dur="2.4s" />}
          <g transform={`translate(24 0) scale(${STAR_SCALE})`}>
            <path
              d={PROP_PATHS.star}
              fill={face.spark}
              stroke={face.ink}
              strokeWidth={ink / STAR_SCALE}
              strokeLinejoin="round"
            />
          </g>
        </g>
      ))}
    </g>
  );
}

/** 双手端着的 iPad，屏幕上是这张任务卡的进度。 */
export function TabletProp({
  progress,
  ink,
  animated,
}: {
  progress: number;
  ink: number;
  animated: boolean;
}) {
  const { office } = useStudioTheme();
  const c = office.colors;
  const done = Math.max(4, (38 * progress) / 100);
  return (
    <g>
      <rect
        x={22}
        y={60}
        width={56}
        height={36}
        rx={5}
        fill={c.monitor}
        stroke={c.ink}
        strokeWidth={ink}
        strokeLinejoin="round"
      />
      <rect x={27} y={64} width={46} height={27} rx={2} fill={c.screenOn} />
      <rect x={31} y={68} width={30} height={3.5} rx={1.75} fill={c.code}>
        {animated && <Loop attribute="width" values="14;30;14" dur="2.4s" />}
      </rect>
      <rect x={31} y={75} width={22} height={3.5} rx={1.75} fill={c.code} />
      <rect x={31} y={83} width={38} height={4} rx={2} fill={c.paper} />
      <rect x={31} y={83} width={done} height={4} rx={2} fill={c.progress} />
    </g>
  );
}

/** 角色本体的小动作：干活时轻快地点头，闲着时慢悠悠地晃；排队和离开时不晃。 */
export function MoodMotion({ mood }: { mood: RoleMood }) {
  if (mood === ROLE_MOOD.FISH || mood === ROLE_MOOD.DRINK || mood === ROLE_MOOD.PHONE) {
    return <Drift values="0 0;0 1.5;0 0" dur="2.4s" />;
  }
  if (mood === ROLE_MOOD.LEFT || mood === ROLE_MOOD.QUEUED) return null;
  return <Drift values="0 0;0 -2;0 0" dur="0.9s" />;
}
