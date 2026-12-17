/**
 * 角色五官的图形数据：每个部件是一组图元，坐标以脸中心为原点。
 * 图元只声明用哪种画法（`paint`），具体颜色和线宽由样式主题决定；
 * 想加新的眼睛或嘴巴，往这里加一条数据即可，不用改渲染代码。
 */
export type FacePaint = "ink" | "white" | "tongue" | "line" | "hairline" | "whiteOutlined";

export type FacePrimitive =
  | { paint: FacePaint; d: string }
  | { paint: FacePaint; circle: readonly [cx: number, cy: number, r: number] }
  | { paint: FacePaint; ellipse: readonly [cx: number, cy: number, rx: number, ry: number] }
  | {
      paint: FacePaint;
      rect: readonly [x: number, y: number, width: number, height: number, rx: number];
    };

export type FacePart = readonly FacePrimitive[];

const line = (...paths: string[]): FacePrimitive[] => paths.map((d) => ({ paint: "line", d }));

export const EYE_PARTS: Record<string, FacePart> = {
  closed: line("M-17 -6q6 7 12 0", "M5 -6q6 7 12 0"),
  happy: line("M-17 -3q6 -8 12 0", "M5 -3q6 -8 12 0"),
  dots: [
    { paint: "ink", circle: [-10, -6, 4.5] },
    { paint: "ink", circle: [10, -6, 4.5] },
  ],
  googly: [
    { paint: "white", circle: [-11, -6, 9] },
    { paint: "white", circle: [11, -6, 9] },
    { paint: "ink", circle: [-12, -8, 5] },
    { paint: "ink", circle: [10, -8, 5] },
  ],
  side: [
    { paint: "white", ellipse: [-11, -6, 10, 8] },
    { paint: "white", ellipse: [11, -6, 10, 8] },
    { paint: "ink", circle: [-6, -6, 4.5] },
    { paint: "ink", circle: [16, -6, 4.5] },
  ],
  squint: line("M-17 -11L-8 -6L-17 -1", "M17 -11L8 -6L17 -1"),
  sleepy: [
    { paint: "white", circle: [-10, -5, 8] },
    { paint: "white", circle: [10, -5, 8] },
    { paint: "ink", circle: [-10, -2, 4] },
    { paint: "ink", circle: [10, -2, 4] },
    { paint: "ink", d: "M-18 -5a8 8 0 0 1 16 0Z" },
    { paint: "ink", d: "M2 -5a8 8 0 0 1 16 0Z" },
  ],
  wink: [{ paint: "ink", circle: [-10, -6, 4.5] }, ...line("M5 -3q6 -8 12 0")],
  focus: [
    ...line("M-18 -13L-5 -9", "M18 -13L5 -9"),
    { paint: "ink", circle: [-11, -3, 4] },
    { paint: "ink", circle: [11, -3, 4] },
  ],
  dizzy: line("M-15 -10L-7 -2M-7 -10L-15 -2", "M7 -10L15 -2M15 -10L7 -2"),
};

export const MOUTH_PARTS: Record<string, FacePart> = {
  none: [],
  smile: line("M-12 6q12 12 24 0"),
  small: line("M-5 8q5 5 10 0"),
  grin: [
    { paint: "ink", d: "M-11 5H11A11 11 0 0 1 -11 5Z" },
    { paint: "tongue", ellipse: [0, 12, 6, 3.5] },
  ],
  tongue: [{ paint: "tongue", ellipse: [5, 13, 4, 5] }, ...line("M-12 6q12 12 24 0")],
  flat: line("M-7 10H7"),
  o: [{ paint: "ink", ellipse: [0, 10, 4.5, 5.5] }],
  frown: line("M-10 14q10 -10 20 0"),
  teeth: [
    { paint: "whiteOutlined", rect: [-11, 4, 22, 10, 5] },
    { paint: "hairline", d: "M-11 9H11" },
  ],
};

/** 表情包小道具和场景共用的图形，坐标以图形中心为原点。 */
export const PROP_PATHS = {
  spark: "M0 -7Q1.2 -1.2 7 0Q1.2 1.2 0 7Q-1.2 1.2 -7 0Q-1.2 -1.2 0 -7Z",
  star: "M0 -7L2.1 -2.6L6.7 -2.2L3.2 0.9L4.2 5.6L0 3.1L-4.2 5.6L-3.2 0.9L-6.7 -2.2L-2.1 -2.6Z",
  question: "M-4 -4q4 -5 8 0q0 3 -4 4v2",
  crown: "M30 14L34 -6L46 6L54 -8L62 6L72 -6L70 14Z",
  z: "M-3 -3H3L-3 3H3",
  drop: "M0 -7C3 -2 5 1 5 3.5A5 5 0 0 1 -5 3.5C-5 1 -3 -2 0 -7Z",
  fishBody: "M-10 0C-4 -9 8 -9 13 0C8 9 -4 9 -10 0Z",
  fishTail: "M-9 0L-18 -7Q-15 0 -18 7Z",
  fishStripe: "M1 -6Q-2 0 1 6",
  cup: "M-9 -12H9L6 12H-6Z",
  cupWater: "M-8 -6H8L6.5 6H-6.5Z",
  cupBand: "M-7.5 -2H7.5",
} as const;
