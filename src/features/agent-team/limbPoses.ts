/**
 * 角色的手脚姿势，画在 100×100 的角色画布上，可以超出画布。
 *
 * 胳膊和腿是从身体里伸出来的黑线，画在身体后面，所以任何形状都能接上；腿的末端拐一下当脚。
 * 手是圆球，画在最前面，好拿住杯子、鱼、手机、iPad 和箱子。
 * 负责人坐在大办公桌后面，不画腿；工位上的人侧坐在椅子上，腿和站着时一样长，膝盖弯、脚悬空。
 * 线宽、手脚大小和颜色在样式主题里，这里只有位置。
 */
import { ROLE_MOOD, type RoleMood } from "./roleMood";

export const LIMB_POSE = {
  TYPING: "typing",
  RESTING: "resting",
  SEATED_TYPING: "seatedTyping",
  SEATED_RESTING: "seatedResting",
  /** 坐在工位上，一只手举着杯子、鱼或手机。 */
  SEATED_HOLD: "seatedHold",
  /** 趴在桌上晕过去，配 `RoleFace` 的 `faint`。 */
  FAINT: "faint",
  STAND: "stand",
  CARRY: "carry",
  DRINK: "drink",
  FISH: "fish",
  WALK: "walk",
  WALK_HOLD: "walkHold",
  /** 双手端着 iPad，配 `RoleFace` 的 `tablet`。 */
  TABLET_WALK: "tabletWalk",
  TABLET_STAND: "tabletStand",
} as const;

export type LimbPose = (typeof LIMB_POSE)[keyof typeof LIMB_POSE];

type Point = readonly [number, number];

/** 一条腿：从胯部往下的黑线，末端拐一下当脚。 */
export interface Leg {
  path: string;
  hip: Point;
}

export interface PoseDef {
  arms: string[];
  hands: Point[];
  legs: Leg[];
  /** 双手轮流敲桌面。 */
  typing?: boolean;
  /** 两条腿前后摆，配走路。 */
  walking?: boolean;
  /** 双手抱着一个纸箱。 */
  carrying?: boolean;
}

const STAND_LEGS: Leg[] = [
  { path: "M42 80V110H33", hip: [42, 80] },
  { path: "M58 80V110H67", hip: [58, 80] },
];
/** 侧坐：大腿往前、膝盖弯、小腿垂下，脚尖朝前。 */
const SEATED_LEGS: Leg[] = [
  { path: "M44 83L28 88L27 108H17", hip: [44, 83] },
  { path: "M34 83L19 88L17 108H8", hip: [34, 83] },
];
const WALK_LEGS: Leg[] = [
  { path: "M42 80L36 110H27", hip: [42, 80] },
  { path: "M58 80L64 110H73", hip: [58, 80] },
];
const HANGING_ARM = "M34 64Q18 76 16 90";
const HANGING_HAND: Point = [16, 91];
const HOLDING_ARM = "M66 64Q86 74 82 84";
const HOLDING_HAND: Point = [82, 84];
const TABLET_ARMS = ["M36 60Q20 66 22 80", "M64 60Q80 66 78 80"];
const TABLET_HANDS: Point[] = [
  [22, 80],
  [78, 80],
];

export const LIMB_POSES: Record<LimbPose, PoseDef> = {
  [LIMB_POSE.TYPING]: {
    arms: ["M34 66Q12 76 6 90", "M64 72Q48 90 30 92"],
    hands: [
      [6, 90],
      [30, 92],
    ],
    legs: [],
    typing: true,
  },
  [LIMB_POSE.RESTING]: {
    arms: ["M34 66Q20 80 22 90", "M66 66Q80 80 78 90"],
    hands: [
      [22, 90],
      [78, 90],
    ],
    legs: [],
  },
  [LIMB_POSE.SEATED_TYPING]: {
    arms: ["M12 66Q0 71 -9 80", "M22 72Q17 77 16 82"],
    hands: [
      [-9, 80],
      [16, 82],
    ],
    legs: SEATED_LEGS,
    typing: true,
  },
  [LIMB_POSE.SEATED_RESTING]: {
    arms: ["M16 69Q11 76 9 82", "M88 69Q92 76 91 82"],
    hands: [
      [9, 82],
      [91, 82],
    ],
    legs: SEATED_LEGS,
  },
  [LIMB_POSE.SEATED_HOLD]: {
    arms: ["M16 69Q11 76 9 82", "M84 70Q100 62 90 52"],
    hands: [
      [9, 82],
      [90, 52],
    ],
    legs: SEATED_LEGS,
  },
  [LIMB_POSE.FAINT]: {
    arms: ["M14 66Q-2 72 -14 76", "M30 72Q18 80 4 82"],
    hands: [
      [-14, 76],
      [4, 82],
    ],
    legs: SEATED_LEGS,
  },
  [LIMB_POSE.STAND]: {
    arms: [HANGING_ARM, "M66 64Q82 76 84 90"],
    hands: [HANGING_HAND, [84, 91]],
    legs: STAND_LEGS,
  },
  [LIMB_POSE.CARRY]: {
    arms: TABLET_ARMS,
    hands: TABLET_HANDS,
    legs: WALK_LEGS,
    walking: true,
    carrying: true,
  },
  [LIMB_POSE.DRINK]: {
    arms: [HANGING_ARM, HOLDING_ARM],
    hands: [HANGING_HAND, HOLDING_HAND],
    legs: STAND_LEGS,
  },
  [LIMB_POSE.FISH]: {
    arms: [HANGING_ARM, "M66 64Q80 76 76 84"],
    hands: [HANGING_HAND, [76, 84]],
    legs: STAND_LEGS,
  },
  [LIMB_POSE.WALK]: {
    arms: [HANGING_ARM, "M66 64Q82 76 84 90"],
    hands: [HANGING_HAND, [84, 91]],
    legs: WALK_LEGS,
    walking: true,
  },
  [LIMB_POSE.WALK_HOLD]: {
    arms: [HANGING_ARM, HOLDING_ARM],
    hands: [HANGING_HAND, HOLDING_HAND],
    legs: WALK_LEGS,
    walking: true,
  },
  [LIMB_POSE.TABLET_WALK]: {
    arms: TABLET_ARMS,
    hands: TABLET_HANDS,
    legs: WALK_LEGS,
    walking: true,
  },
  [LIMB_POSE.TABLET_STAND]: { arms: TABLET_ARMS, hands: TABLET_HANDS, legs: STAND_LEGS },
};

/** 抱着的纸箱，盖在身体前面、手的后面。 */
export const CARRY_BOX = { x: 24, y: 68, width: 52, height: 26, rx: 4, fold: "M38 76H62" };

/** 双手敲桌面的节奏：两只手错开半拍。 */
export const TYPING_BEAT = { values: "0 0;0 -4;0 0", dur: "0.36s", offset: 0.18 };
/** 走路时腿绕胯部前后摆的角度。 */
export const WALK_SWING = { degrees: 14, dur: "0.8s" };

/** 按状态选姿势：工位上干活敲键盘、等活手搭桌上，闲着站着拿道具，离开的人抱箱子走。 */
export function moodPose(mood: RoleMood): LimbPose {
  switch (mood) {
    case ROLE_MOOD.QUEUED:
      return LIMB_POSE.SEATED_RESTING;
    case ROLE_MOOD.DRINK:
    case ROLE_MOOD.PHONE:
      return LIMB_POSE.DRINK;
    case ROLE_MOOD.FISH:
      return LIMB_POSE.FISH;
    case ROLE_MOOD.LEFT:
      return LIMB_POSE.CARRY;
    default:
      return LIMB_POSE.SEATED_TYPING;
  }
}
