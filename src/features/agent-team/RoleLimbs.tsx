import { CARRY_BOX, LIMB_POSES, TYPING_BEAT, WALK_SWING, type LimbPose } from "./limbPoses";
import type { FaceStyle } from "./studioTheme";

const THIN_EDGE = 3;
const HAIRLINE_EDGE = 2;

interface LimbPaint {
  pose: LimbPose;
  color: string;
  face: FaceStyle;
  outlined: boolean;
  motion: boolean;
  /** 场景统一线宽换算到角色画布后的粗细；不给就用样式主题里的。 */
  ink?: number;
}

/** 胳膊和腿：黑线，放在身体后面，接口被身体挡住。 */
export function LimbsBehind({ pose, face, motion, ink }: LimbPaint) {
  const def = LIMB_POSES[pose];
  const strokes = (paths: string[]) => (
    <g
      fill="none"
      stroke={face.ink}
      strokeWidth={ink ?? face.limbWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
  return (
    <>
      {def.legs.map((leg, index) => (
        <g key={leg.path}>
          {motion && def.walking && (
            <animateTransform
              attributeName="transform"
              type="rotate"
              values={[1, -1, 1]
                .map((sign) => {
                  const angle = (index === 0 ? sign : -sign) * WALK_SWING.degrees;
                  return `${angle} ${leg.hip[0]} ${leg.hip[1]}`;
                })
                .join(";")}
              dur={WALK_SWING.dur}
              repeatCount="indefinite"
            />
          )}
          {strokes([leg.path])}
        </g>
      ))}
      {strokes(def.arms)}
    </>
  );
}

/** 圆球手（和抱着的箱子）：画在表情道具之后，才像是拿着东西。 */
export function LimbsInFront({ pose, color, face, outlined, motion, ink }: LimbPaint) {
  const def = LIMB_POSES[pose];
  const edge = ink ?? (outlined ? THIN_EDGE : HAIRLINE_EDGE);
  return (
    <>
      {def.carrying && (
        <g stroke={face.ink} strokeWidth={edge} strokeLinejoin="round" strokeLinecap="round">
          <rect
            x={CARRY_BOX.x}
            y={CARRY_BOX.y}
            width={CARRY_BOX.width}
            height={CARRY_BOX.height}
            rx={CARRY_BOX.rx}
            fill={face.box}
          />
          <path d={CARRY_BOX.fold} fill="none" />
        </g>
      )}
      {def.hands.map(([cx, cy], index) => (
        <g key={`${cx}-${cy}`}>
          {motion && def.typing && (
            <animateTransform
              attributeName="transform"
              type="translate"
              values={TYPING_BEAT.values}
              dur={TYPING_BEAT.dur}
              begin={`${index * TYPING_BEAT.offset}s`}
              repeatCount="indefinite"
            />
          )}
          <circle
            cx={cx}
            cy={cy}
            r={face.handRadius}
            fill={color}
            stroke={face.ink}
            strokeWidth={edge}
          />
        </g>
      ))}
    </>
  );
}
