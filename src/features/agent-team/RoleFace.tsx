import { colorById, roundedStroke, shapeById, type RoleAppearance } from "./roleAppearance";
import {
  EYE_PARTS,
  MOUTH_PARTS,
  type FacePaint,
  type FacePart,
  type FacePrimitive,
} from "./roleFaceParts";
import { DizzyStars, MoodMotion, MoodProps, PROP_INK, TabletProp } from "./MoodProps";
import { LimbsBehind, LimbsInFront } from "./RoleLimbs";
import { LIMB_POSES, type LimbPose } from "./limbPoses";
import { PROP_PATHS } from "./roleFaceParts";
import { prefersReducedMotion, withMood, type RoleMood } from "./roleMood";
import { useStudioTheme, type FaceStyle } from "./studioTheme";

const HAIRLINE = 2;
const OUTLINED_PART = 3;
/** 趴到桌上：绕脚下转倒，再往上提一点，脸贴在键盘上。 */
const FAINT_TILT = "translate(-2 -30) rotate(-72 50 100)";

function paintProps(paint: FacePaint, face: FaceStyle) {
  const stroke = { stroke: face.ink, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  switch (paint) {
    case "white":
      return { fill: face.white };
    case "tongue":
      return { fill: face.tongue };
    case "line":
      return { ...stroke, fill: "none", strokeWidth: face.lineWidth };
    case "hairline":
      return { ...stroke, fill: "none", strokeWidth: HAIRLINE };
    case "whiteOutlined":
      return { ...stroke, fill: face.white, strokeWidth: OUTLINED_PART };
    default:
      return { fill: face.ink };
  }
}

function Primitive({ part, face }: { part: FacePrimitive; face: FaceStyle }) {
  const paint = paintProps(part.paint, face);
  if ("circle" in part) {
    const [cx, cy, r] = part.circle;
    return <circle cx={cx} cy={cy} r={r} {...paint} />;
  }
  if ("ellipse" in part) {
    const [cx, cy, rx, ry] = part.ellipse;
    return <ellipse cx={cx} cy={cy} rx={rx} ry={ry} {...paint} />;
  }
  if ("rect" in part) {
    const [x, y, width, height, rx] = part.rect;
    return <rect x={x} y={y} width={width} height={height} rx={rx} {...paint} />;
  }
  return <path d={part.d} {...paint} />;
}

function Part({ part, face }: { part: FacePart; face: FaceStyle }) {
  return (
    <>
      {part.map((primitive, index) => (
        <Primitive key={index} part={primitive} face={face} />
      ))}
    </>
  );
}

/**
 * 角色外观的 SVG 画像。单独使用时尺寸由 className 决定；
 * 嵌进办公室场景时用 `frame` 指定在场景里的位置和边长。
 * 给了 `mood` 就换成对应的表情包，`animated` 打开小动作。
 */
export function RoleFace({
  appearance,
  mood,
  animated = false,
  outlined = false,
  pose,
  frame,
  faint = false,
  tablet,
  crown = false,
  className,
  label,
}: {
  appearance: RoleAppearance;
  mood?: RoleMood;
  animated?: boolean;
  /** 加粗黑描边，配办公室插画的画风。 */
  outlined?: boolean;
  /** 给了就画手脚，摆成这个姿势；小头像不给。 */
  pose?: LimbPose;
  /** 嵌进场景时可带 `line`：场景里的黑线粗细，外圈和手脚按它换算，和场景物件一样粗。 */
  frame?: { x: number; y: number; size: number; line?: number };
  /** 趴在桌上晕过去，头上转星星；配 `LIMB_POSE.FAINT`。 */
  faint?: boolean;
  /** 端着 iPad 看这张卡的进度（0–100），代替表情道具。 */
  tablet?: number;
  /** 负责人头上的皇冠。 */
  crown?: boolean;
  className?: string;
  label?: string;
}) {
  const { face, office } = useStudioTheme();
  const look = withMood(appearance, mood);
  const shape = shapeById(look.shape);
  const color = colorById(look.color);
  const stroke = roundedStroke(shape);
  const motion = animated && !prefersReducedMotion();
  const ink = frame?.line && (frame.line * 100) / frame.size;
  const outlineWidth = ink ? 2 * ink : face.outlineWidth;
  const limbs = pose && { pose, color, face, outlined, motion, ink };
  const poseDef = pose ? LIMB_POSES[pose] : undefined;
  const bob = motion && !poseDef?.walking && !faint;
  const propInk = ink || PROP_INK;
  const props =
    tablet !== undefined ? (
      <TabletProp progress={tablet} ink={propInk} animated={motion} />
    ) : (
      mood && <MoodProps mood={mood} animated={motion} ink={propInk} hand={poseDef?.hands[1]} />
    );
  return (
    <svg
      viewBox="0 0 100 100"
      x={frame?.x}
      y={frame?.y}
      width={frame?.size}
      height={frame?.size}
      overflow="visible"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g transform={faint ? FAINT_TILT : undefined}>
        <g>
          {bob && mood && <MoodMotion mood={mood} />}
          {limbs && <LimbsBehind {...limbs} />}
          {outlined && (
            <g
              fill={face.ink}
              stroke={face.ink}
              strokeWidth={(stroke ?? 0) + outlineWidth}
              strokeLinejoin="round"
            >
              {shape.paths.map((d) => (
                <path key={d} d={d} />
              ))}
            </g>
          )}
          <g
            fill={color}
            stroke={stroke ? color : undefined}
            strokeWidth={stroke}
            strokeLinejoin="round"
          >
            {shape.paths.map((d) => (
              <path key={d} d={d} />
            ))}
          </g>
          <g
            transform={`translate(${shape.face.x} ${shape.face.y}) scale(${shape.face.scale * face.featureScale})`}
          >
            <Part part={EYE_PARTS[look.eyes] ?? EYE_PARTS.closed} face={face} />
            <Part part={MOUTH_PARTS[look.mouth] ?? []} face={face} />
          </g>
          {crown && (
            <path
              d={PROP_PATHS.crown}
              fill={office.colors.crown}
              stroke={face.ink}
              strokeWidth={propInk}
              strokeLinejoin="round"
            />
          )}
        </g>
        {!faint && props}
        {limbs && <LimbsInFront {...limbs} />}
      </g>
      {faint && <DizzyStars ink={propInk} animated={motion} />}
    </svg>
  );
}
