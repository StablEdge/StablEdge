/*
 * 角色形象数据，从桌面端团队页角色的「外观」设计（src/features/agent-team/AppearanceDesigner.tsx）原样移植，改动时两边一起改，画出来才和团队页一样：
 * - 形状、颜色、官方预设：src/features/agent-team/roleAppearance.ts
 * - 眼睛、嘴巴、道具图形：src/features/agent-team/roleFaceParts.ts
 * - 手脚站姿：src/features/agent-team/limbPoses.ts（只取桌宠用到的站姿）
 * - 表情包：src/features/agent-team/roleMood.ts（MOOD_FACE）
 * - 颜色与线宽：src/features/agent-team/studioTheme.ts（DEFAULT_FACE_STYLE 与道具用到的办公室配色）
 * - 道具尺寸：src/features/agent-team/MoodProps.tsx、RoleLimbs.tsx、RoleFace.tsx
 * 图形都画在 100×100 画布上；五官以 (0, 0) 为中心，由形状决定放在哪、缩放多少。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const CENTER = 50;
  const DIGITS = 2;

  function circle(cx, cy, r) {
    return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0Z`;
  }

  function roundRect(x, y, w, h, r) {
    return [
      `M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}`,
      `V${y + h - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + h}`,
      `H${x + r}A${r} ${r} 0 0 1 ${x} ${y + h - r}`,
      `V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z`,
    ].join("");
  }

  function star(points, outer, inner) {
    const vertices = Array.from({ length: points * 2 }, (_, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI) / points;
      const radius = index % 2 === 0 ? outer : inner;
      const x = (CENTER + radius * Math.cos(angle)).toFixed(DIGITS);
      const y = (CENTER + radius * Math.sin(angle)).toFixed(DIGITS);
      return `${x} ${y}`;
    });
    return `M${vertices.join("L")}Z`;
  }

  function ring(count, distance, radius) {
    return Array.from({ length: count }, (_, index) => {
      const angle = -Math.PI / 2 + (index * 2 * Math.PI) / count;
      return circle(CENTER + distance * Math.cos(angle), CENTER + distance * Math.sin(angle), radius);
    });
  }

  const FACE = Object.freeze({ x: CENTER, y: CENTER, scale: 1 });

  const SHAPES = [
    { id: "circle", paths: [circle(50, 50, 44)], face: FACE },
    {
      id: "flower",
      paths: [circle(31, 31, 23), circle(69, 31, 23), circle(31, 69, 23), circle(69, 69, 23), roundRect(26, 26, 48, 48, 4)],
      face: FACE,
    },
    {
      id: "clover",
      paths: [circle(50, 26, 23), circle(50, 74, 23), circle(26, 50, 23), circle(74, 50, 23), circle(50, 50, 24)],
      face: { ...FACE, scale: 0.95 },
    },
    {
      id: "stack",
      paths: [roundRect(8, 8, 84, 44, 22), roundRect(8, 48, 84, 44, 22), roundRect(18, 30, 64, 40, 0)],
      face: FACE,
    },
    {
      id: "crown",
      paths: [roundRect(8, 32, 84, 60, 16), circle(25, 30, 17), circle(50, 26, 17), circle(75, 30, 17)],
      face: { x: CENTER, y: 60, scale: 0.95 },
    },
    {
      id: "arch",
      paths: ["M8 52A42 42 0 0 1 92 52V84A8 8 0 0 1 84 92H16A8 8 0 0 1 8 84Z"],
      face: { x: CENTER, y: 58, scale: 1 },
    },
    { id: "hexagon", paths: ["M30 12H70L90 50L70 88H30L10 50Z"], rounded: true, face: FACE },
    { id: "triangle", paths: ["M50 14L90 84H10Z"], rounded: true, face: { x: CENTER, y: 64, scale: 0.75 } },
    { id: "square", paths: [roundRect(10, 10, 80, 80, 14)], face: FACE },
    {
      id: "cloud",
      paths: [roundRect(14, 8, 72, 30, 15), roundRect(8, 35, 84, 30, 15), roundRect(14, 62, 72, 30, 15)],
      face: FACE,
    },
    { id: "leaf", paths: ["M92 8V58A34 34 0 0 1 58 92H8V42A34 34 0 0 1 42 8Z"], face: FACE },
    { id: "quarter", paths: ["M8 92V8A84 84 0 0 1 92 92Z"], face: { x: 40, y: 62, scale: 0.85 } },
    { id: "sun", paths: [star(12, 46, 34)], rounded: true, face: { ...FACE, scale: 0.9 } },
    { id: "burst", paths: [star(28, 46, 40)], face: FACE },
    {
      id: "heart",
      paths: ["M50 90C22 70 6 54 6 34A22 22 0 0 1 50 24A22 22 0 0 1 94 34C94 54 78 70 50 90Z"],
      face: { x: CENTER, y: 46, scale: 0.9 },
    },
    { id: "petals", paths: [...ring(5, 26, 22), circle(50, 50, 26)], face: { ...FACE, scale: 0.9 } },
  ];

  /** 角色是插画，不跟随明暗主题，所以用固定色值。 */
  const COLORS = [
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

  const line = (...paths) => paths.map((d) => ({ paint: "line", d }));

  const EYE_PARTS = {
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

  const MOUTH_PARTS = {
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

  const PROP_PATHS = {
    spark: "M0 -7Q1.2 -1.2 7 0Q1.2 1.2 0 7Q-1.2 1.2 -7 0Q-1.2 -1.2 0 -7Z",
    question: "M-4 -4q4 -5 8 0q0 3 -4 4v2",
    drop: "M0 -7C3 -2 5 1 5 3.5A5 5 0 0 1 -5 3.5C-5 1 -3 -2 0 -7Z",
    fishBody: "M-10 0C-4 -9 8 -9 13 0C8 9 -4 9 -10 0Z",
    fishTail: "M-9 0L-18 -7Q-15 0 -18 7Z",
    fishStripe: "M1 -6Q-2 0 1 6",
    cup: "M-9 -12H9L6 12H-6Z",
    cupWater: "M-8 -6H8L6.5 6H-6.5Z",
    cupBand: "M-7.5 -2H7.5",
  };

  const look = (shape, color, eyes, mouth) => ({ shape, color, eyes, mouth });

  /** 官方预设，顺序即设计器里的顺序。 */
  const PRESETS = {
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
  };

  /** 表情包只换五官，形状和颜色是角色自己的。键与 constants.js 的 MOOD 一致。 */
  const MOOD_FACE = {
    thinking: { eyes: "side", mouth: "small" },
    focused: { eyes: "focus", mouth: "flat" },
    almost: { eyes: "happy", mouth: "smile" },
    queued: { eyes: "googly", mouth: "o" },
    drink: { eyes: "closed", mouth: "o" },
    phone: { eyes: "wink", mouth: "smile" },
    fish: { eyes: "happy", mouth: "tongue" },
    left: { eyes: "dizzy", mouth: "frown" },
  };

  const STAND_LEGS = ["M42 80V110H33", "M58 80V110H67"];
  const HANGING_ARM = "M34 64Q18 76 16 90";
  const HANGING_HAND = [16, 91];

  /** 键与 constants.js 的 POSE 一致；手的第二项是拿道具的那只手。 */
  const LIMB_POSES = {
    stand: { arms: [HANGING_ARM, "M66 64Q82 76 84 90"], hands: [HANGING_HAND, [84, 91]], legs: STAND_LEGS },
    drink: { arms: [HANGING_ARM, "M66 64Q86 74 82 84"], hands: [HANGING_HAND, [82, 84]], legs: STAND_LEGS },
    fish: { arms: [HANGING_ARM, "M66 64Q80 76 76 84"], hands: [HANGING_HAND, [76, 84]], legs: STAND_LEGS },
    tabletStand: {
      arms: ["M36 60Q20 66 22 80", "M64 60Q80 66 78 80"],
      hands: [
        [22, 80],
        [78, 80],
      ],
      legs: STAND_LEGS,
    },
  };

  const FACE_STYLE = {
    ink: "#1C1C1C",
    white: "#FFFFFF",
    tongue: "#F0483E",
    sweat: "#8FD3FF",
    spark: "#FFC61F",
    fish: "#FF9F43",
    fishFin: "#E5533D",
    water: "#1EA7FF",
    lineWidth: 3.5,
    featureScale: 1.3,
    limbWidth: 4.5,
    handRadius: 6.5,
  };

  /** 道具用到的办公室配色（studioTheme.ts DEFAULT_OFFICE_COLORS 的子集）。 */
  const PROP_COLORS = {
    warning: "#F5A524",
    sky: "#9FD4F5",
    screenQueued: "#FFD84D",
    canvas: "#FFB8D9",
    monitor: "#2B2F33",
    screenOn: "#F3ECD6",
    code: "#2F5D8C",
    paper: "#C9C3B6",
    progress: "#3BA55C",
  };

  /** RoleFace.tsx / RoleLimbs.tsx / roleAppearance.ts 里的线宽常量。 */
  const STROKES = { rounded: 8, hairline: 2, outlinedPart: 3, handEdge: 2, propInk: 3.5 };

  NS.roleData = Object.freeze({
    SHAPES,
    COLORS,
    EYE_PARTS,
    MOUTH_PARTS,
    PROP_PATHS,
    PRESETS,
    PRESET_IDS: Object.keys(PRESETS),
    SHAPE_IDS: SHAPES.map((shape) => shape.id),
    COLOR_IDS: COLORS.map((color) => color.id),
    EYE_IDS: Object.keys(EYE_PARTS),
    MOUTH_IDS: Object.keys(MOUTH_PARTS),
    MOOD_FACE,
    MOOD_IDS: Object.keys(MOOD_FACE),
    LIMB_POSES,
    FACE_STYLE,
    PROP_COLORS,
    STROKES,
  });
})();
