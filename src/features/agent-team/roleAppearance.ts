/**
 * 角色外观：形状 + 颜色 + 眼睛 + 嘴巴。
 *
 * 外观是纯数据，跟角色定义一起保存、导出和分享；渲染只认这里的部件 id，
 * 不认识的 id 回落到第一项，旧角色包或别人做的角色包在本机也能显示。
 * 图形都画在 100×100 的画布上，五官以 (0, 0) 为中心，由形状决定放在哪、缩放多少。
 * 五官图形在 `roleFaceParts.ts`，颜色和线宽在样式主题里。
 */
import { EYE_PARTS, MOUTH_PARTS } from "./roleFaceParts";

export interface RoleAppearance {
  shape: string;
  color: string;
  eyes: string;
  mouth: string;
}

export interface ShapeDef {
  id: string;
  paths: string[];
  /** 尖角多边形加同色描边圆角。 */
  rounded?: boolean;
  face: { x: number; y: number; scale: number };
}

const CENTER = 50;
const ROUNDED_STROKE = 8;

function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
}

function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  return [
    `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}`,
    `V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
    `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}`,
    `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`,
  ].join("");
}

function star(points: number, outer: number, inner: number): string {
  const vertices = Array.from({ length: points * 2 }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / points;
    const radius = index % 2 === 0 ? outer : inner;
    return `${(CENTER + radius * Math.cos(angle)).toFixed(2)} ${(CENTER + radius * Math.sin(angle)).toFixed(2)}`;
  });
  return `M${vertices.join("L")}Z`;
}

function ring(count: number, distance: number, radius: number): string[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
    return circle(CENTER + distance * Math.cos(angle), CENTER + distance * Math.sin(angle), radius);
  });
}

const FACE = { x: CENTER, y: CENTER, scale: 1 };

export const ROLE_SHAPES: ShapeDef[] = [
  { id: "circle", paths: [circle(50, 50, 44)], face: FACE },
  {
    id: "flower",
    paths: [
      circle(31, 31, 23),
      circle(69, 31, 23),
      circle(31, 69, 23),
      circle(69, 69, 23),
      roundRect(26, 26, 48, 48, 4),
    ],
    face: FACE,
  },
  {
    id: "clover",
    paths: [
      circle(50, 26, 23),
      circle(50, 74, 23),
      circle(26, 50, 23),
      circle(74, 50, 23),
      circle(50, 50, 24),
    ],
    face: { ...FACE, scale: 0.95 },
  },
  {
    id: "stack",
    paths: [
      roundRect(8, 8, 84, 44, 22),
      roundRect(8, 48, 84, 44, 22),
      roundRect(18, 30, 64, 40, 0),
    ],
    face: FACE,
  },
  {
    id: "crown",
    paths: [
      roundRect(8, 32, 84, 60, 16),
      circle(25, 30, 17),
      circle(50, 26, 17),
      circle(75, 30, 17),
    ],
    face: { x: CENTER, y: 60, scale: 0.95 },
  },
  {
    id: "arch",
    paths: ["M8 52A42 42 0 0 1 92 52V84A8 8 0 0 1 84 92H16A8 8 0 0 1 8 84Z"],
    face: { x: CENTER, y: 58, scale: 1 },
  },
  {
    id: "hexagon",
    paths: ["M30 12H70L90 50L70 88H30L10 50Z"],
    rounded: true,
    face: FACE,
  },
  {
    id: "triangle",
    paths: ["M50 14L90 84H10Z"],
    rounded: true,
    face: { x: CENTER, y: 64, scale: 0.75 },
  },
  { id: "square", paths: [roundRect(10, 10, 80, 80, 14)], face: FACE },
  {
    id: "cloud",
    paths: [
      roundRect(14, 8, 72, 30, 15),
      roundRect(8, 35, 84, 30, 15),
      roundRect(14, 62, 72, 30, 15),
    ],
    face: FACE,
  },
  {
    id: "leaf",
    paths: ["M92 8V58A34 34 0 0 1 58 92H8V42A34 34 0 0 1 42 8Z"],
    face: FACE,
  },
  {
    id: "quarter",
    paths: ["M8 92V8A84 84 0 0 1 92 92Z"],
    face: { x: 40, y: 62, scale: 0.85 },
  },
  { id: "sun", paths: [star(12, 46, 34)], rounded: true, face: { ...FACE, scale: 0.9 } },
  { id: "burst", paths: [star(28, 46, 40)], face: FACE },
  {
    id: "heart",
    paths: ["M50 90C22 70 6 54 6 34A22 22 0 0 1 50 24A22 22 0 0 1 94 34C94 54 78 70 50 90Z"],
    face: { x: CENTER, y: 46, scale: 0.9 },
  },
  { id: "petals", paths: [...ring(5, 26, 22), circle(50, 50, 26)], face: { ...FACE, scale: 0.9 } },
];

/** 官方配色。角色外观是插画，不跟随明暗主题，所以用固定色值而不是语义色。 */
export const ROLE_COLORS = [
  { id: "pink", value: "#FFA6D1" },
  { id: "rose", value: "#FF6FB7" },
  { id: "purple", value: "#9B5FD3" },
  { id: "lavender", value: "#B48BE0" },
  { id: "sky", value: "#1EA7FF" },
  { id: "blue", value: "#2A5FE8" },
  { id: "forest", value: "#1F7A3E" },
  { id: "green", value: "#12A75A" },
  { id: "vermilion", value: "#FF5B1F" },
  { id: "orange", value: "#FF7E1B" },
  { id: "amber", value: "#FFA41C" },
  { id: "yellow", value: "#FFC61F" },
];

export const ROLE_EYES = Object.keys(EYE_PARTS);
export const ROLE_MOUTHS = Object.keys(MOUTH_PARTS);

const look = (shape: string, color: string, eyes: string, mouth: string): RoleAppearance => ({
  shape,
  color,
  eyes,
  mouth,
});

/** 官方预设：一组搭配好的外观，名字是它给人的感觉。 */
export const ROLE_PRESETS = {
  excited: look("circle", "pink", "closed", "smile"),
  joyful: look("flower", "rose", "closed", "smile"),
  grateful: look("stack", "purple", "closed", "small"),
  energized: look("crown", "lavender", "closed", "small"),
  sensitive: look("arch", "sky", "closed", "none"),
  curious: look("hexagon", "blue", "googly", "none"),
  bored: look("circle", "forest", "googly", "none"),
  stressed: look("triangle", "green", "squint", "flat"),
  serious: look("square", "vermilion", "sleepy", "flat"),
  shy: look("circle", "orange", "side", "none"),
  calm: look("cloud", "amber", "closed", "flat"),
  guilty: look("quarter", "yellow", "side", "none"),
  sunny: look("sun", "yellow", "dots", "smile"),
  sweet: look("heart", "vermilion", "happy", "grin"),
  playful: look("petals", "pink", "wink", "tongue"),
  startled: look("burst", "orange", "googly", "teeth"),
} satisfies Record<string, RoleAppearance>;

export type RolePresetId = keyof typeof ROLE_PRESETS;
export const ROLE_PRESET_IDS = Object.keys(ROLE_PRESETS) as RolePresetId[];

export function shapeById(id: string): ShapeDef {
  return ROLE_SHAPES.find((shape) => shape.id === id) ?? ROLE_SHAPES[0];
}

export function colorById(id: string): string {
  return (ROLE_COLORS.find((color) => color.id === id) ?? ROLE_COLORS[0]).value;
}

export function roundedStroke(shape: ShapeDef): number | undefined {
  return shape.rounded ? ROUNDED_STROKE : undefined;
}

/** 没设计过外观的角色按 id 固定分到一个官方预设，同一个角色每次看到都一样。 */
export function defaultAppearance(seed: string): RoleAppearance {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ROLE_PRESETS[ROLE_PRESET_IDS[hash % ROLE_PRESET_IDS.length]];
}

function pick<T>(items: T[], random: () => number): T {
  return items[Math.floor(random() * items.length) % items.length];
}

export function randomAppearance(random: () => number = Math.random): RoleAppearance {
  return {
    shape: pick(ROLE_SHAPES, random).id,
    color: pick(ROLE_COLORS, random).id,
    eyes: pick(ROLE_EYES, random),
    mouth: pick(ROLE_MOUTHS, random),
  };
}

export function sameAppearance(a: RoleAppearance, b: RoleAppearance): boolean {
  return a.shape === b.shape && a.color === b.color && a.eyes === b.eyes && a.mouth === b.mouth;
}
