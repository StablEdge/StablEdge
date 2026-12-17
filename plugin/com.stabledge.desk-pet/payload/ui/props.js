/*
 * 表情包的小道具和身体小动作，照 src/features/agent-team/MoodProps.tsx 移植（数值一致）。
 * 道具画在 100×100 画布外也可以；拿在手里的道具跟着拿东西那只手（hand）走。
 * animated 为假时不加任何 <animate>，系统减少动态效果时就是静止的一张图。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const R = NS.roleData;
  const { el } = NS.render;
  const DEFAULT_HAND = [82, 84];
  const FISH_SCALE = 2.2;
  const QUESTION_SCALE = 1.6;
  const SPARKS = [
    { x: 86, y: -6, scale: 2.8, begin: "0s" },
    { x: 20, y: -12, scale: 2, begin: "0.5s" },
  ];
  const TABLET_BAR_MIN = 4;
  const TABLET_BAR_FULL = 38;
  const PERCENT = 100;
  const CUP_BAND_WIDTH = 2;
  const REPEAT = "indefinite";

  function loop(parent, attributeName, values, dur, begin) {
    el("animate", { attributeName, values, dur, begin, repeatCount: REPEAT }, parent);
  }

  function transformLoop(parent, type, values, dur, begin) {
    el("animateTransform", { attributeName: "transform", type, additive: "sum", values, dur, begin, repeatCount: REPEAT }, parent);
  }

  function lineAttrs(ink) {
    const face = R.FACE_STYLE;
    return { stroke: face.ink, "stroke-width": ink, "stroke-linejoin": "round" };
  }

  function drawFish(parent, width) {
    const face = R.FACE_STYLE;
    const outline = lineAttrs(width);
    const group = el("g", {}, parent);
    el("path", { d: R.PROP_PATHS.fishTail, fill: face.fishFin, ...outline }, group);
    el("path", { d: R.PROP_PATHS.fishBody, fill: face.fish, ...outline }, group);
    el("path", { d: R.PROP_PATHS.fishStripe, fill: "none", stroke: face.fishFin, "stroke-width": width }, group);
    el("circle", { cx: 7, cy: -2, r: 1.8, fill: face.ink }, group);
  }

  function drawThinking(parent, ink, animated) {
    const face = R.FACE_STYLE;
    const line = lineAttrs(ink);
    const group = el("g", {}, parent);
    el("circle", { cx: 84, cy: 12, r: 5, fill: face.white, ...line }, group);
    el("rect", { x: 84, y: -36, width: 46, height: 36, rx: 11, fill: face.white, ...line }, group);
    const mark = el("g", { transform: `translate(107 -20) scale(${QUESTION_SCALE})` }, group);
    const question = el(
      "path",
      {
        d: R.PROP_PATHS.question,
        fill: "none",
        stroke: face.ink,
        "stroke-width": ink / QUESTION_SCALE,
        "stroke-linecap": "round",
      },
      mark,
    );
    if (animated) loop(question, "opacity", "1;0.3;1", "1.6s");
    el("circle", { cy: 6, r: 1.5, fill: face.ink }, mark);
  }

  function drawFocused(parent, ink, animated) {
    const group = el("g", { transform: "translate(86 24)" }, parent);
    const drop = el("path", { d: R.PROP_PATHS.drop, fill: R.FACE_STYLE.sweat, ...lineAttrs(ink) }, group);
    if (!animated) return;
    loop(drop, "opacity", "0;1;1;0", "1.4s");
    transformLoop(group, "translate", "0 -4;0 8", "1.4s");
  }

  function drawAlmost(parent, ink, animated) {
    const group = el("g", {}, parent);
    for (const spark of SPARKS) {
      const holder = el("g", { transform: `translate(${spark.x} ${spark.y}) scale(${spark.scale})` }, group);
      const attrs = { d: R.PROP_PATHS.spark, fill: R.FACE_STYLE.spark, ...lineAttrs(ink / spark.scale) };
      const path = el("path", attrs, holder);
      if (animated) loop(path, "opacity", "1;0.2;1", "1.2s", spark.begin);
    }
  }

  function drawQueued(parent, ink, animated) {
    const face = R.FACE_STYLE;
    const group = el("g", { transform: "translate(90 10)" }, parent);
    el("circle", { r: 9, fill: R.PROP_COLORS.warning, ...lineAttrs(ink) }, group);
    el("rect", { x: -1.5, y: -6, width: 3, height: 7, rx: 1.5, fill: face.white }, group);
    el("circle", { cy: 4, r: 1.6, fill: face.white }, group);
    if (animated) transformLoop(group, "translate", "0 0;0 -3;0 0", "0.8s");
  }

  function drawDrink(parent, ink, animated, [hx, hy]) {
    const face = R.FACE_STYLE;
    const group = el("g", { transform: `translate(${hx + 2} ${hy - 10}) rotate(-18)` }, parent);
    if (animated) transformLoop(group, "rotate", "0;-22;-22;0;0", "2.4s");
    el("path", { d: R.PROP_PATHS.cup, fill: face.white, ...lineAttrs(ink) }, group);
    el("path", { d: R.PROP_PATHS.cupWater, fill: face.water }, group);
    el("path", { d: R.PROP_PATHS.cupBand, fill: "none", stroke: face.water, "stroke-width": CUP_BAND_WIDTH }, group);
  }

  function drawFishProp(parent, ink, animated, [hx, hy]) {
    const transform = `translate(${hx - 2} ${hy - 2}) rotate(-15) scale(${FISH_SCALE})`;
    const group = el("g", { transform }, parent);
    if (animated) transformLoop(group, "rotate", "-14;14;-14", "0.7s");
    drawFish(group, ink / FISH_SCALE);
  }

  function drawPhone(parent, ink, animated, [hx, hy]) {
    const glow = R.PROP_COLORS;
    const group = el("g", { transform: `translate(${hx + 3} ${hy - 13}) rotate(-12)` }, parent);
    el("rect", { x: -7, y: -12, width: 14, height: 24, rx: 3, fill: R.FACE_STYLE.ink, ...lineAttrs(ink) }, group);
    const screen = el("rect", { x: -5, y: -9, width: 10, height: 17, rx: 1.5, fill: glow.sky }, group);
    if (animated) loop(screen, "fill", `${glow.sky};${glow.screenQueued};${glow.canvas};${glow.sky}`, "2.4s");
  }

  const DRAWERS = {
    [C.MOOD.THINKING]: drawThinking,
    [C.MOOD.FOCUSED]: drawFocused,
    [C.MOOD.ALMOST]: drawAlmost,
    [C.MOOD.QUEUED]: drawQueued,
    [C.MOOD.DRINK]: drawDrink,
    [C.MOOD.FISH]: drawFishProp,
    [C.MOOD.PHONE]: drawPhone,
  };

  /** 画在头顶 / 脑门边的道具：和气泡抢同一块地方，气泡显示时由 CSS 藏掉。 */
  const HEAD_PROP_MOODS = new Set([C.MOOD.THINKING, C.MOOD.FOCUSED, C.MOOD.ALMOST, C.MOOD.QUEUED]);

  function drawMoodProps(parent, mood, { animated = false, hand = DEFAULT_HAND } = {}) {
    const draw = DRAWERS[mood];
    if (!draw) return;
    const layer = el("g", { class: HEAD_PROP_MOODS.has(mood) ? C.CLASS.HEAD_PROP : undefined }, parent);
    draw(layer, R.STROKES.propInk, animated, hand || DEFAULT_HAND);
  }

  /** 双手端着的 iPad（MoodProps.tsx TabletProp）。 */
  function drawTablet(parent, { progress, animated = false }) {
    const c = R.PROP_COLORS;
    const ink = R.STROKES.propInk;
    const done = Math.max(TABLET_BAR_MIN, (TABLET_BAR_FULL * progress) / PERCENT);
    const group = el("g", {}, parent);
    el(
      "rect",
      { x: 22, y: 60, width: 56, height: 36, rx: 5, fill: c.monitor, stroke: R.FACE_STYLE.ink, "stroke-width": ink, "stroke-linejoin": "round" },
      group,
    );
    el("rect", { x: 27, y: 64, width: 46, height: 27, rx: 2, fill: c.screenOn }, group);
    const code = el("rect", { x: 31, y: 68, width: 30, height: 3.5, rx: 1.75, fill: c.code }, group);
    if (animated) loop(code, "width", "14;30;14", "2.4s");
    el("rect", { x: 31, y: 75, width: 22, height: 3.5, rx: 1.75, fill: c.code }, group);
    el("rect", { x: 31, y: 83, width: 38, height: 4, rx: 2, fill: c.paper }, group);
    el("rect", { x: 31, y: 83, width: done, height: 4, rx: 2, fill: c.progress }, group);
  }

  /** 身体小动作（MoodProps.tsx MoodMotion）：闲着慢悠悠地晃，干活轻快点头，排队和离开不晃。 */
  function drawMoodMotion(parent, mood) {
    if (mood === C.MOOD.FISH || mood === C.MOOD.DRINK || mood === C.MOOD.PHONE) {
      transformLoop(parent, "translate", "0 0;0 1.5;0 0", "2.4s");
      return;
    }
    if (mood === C.MOOD.LEFT || mood === C.MOOD.QUEUED) return;
    transformLoop(parent, "translate", "0 0;0 -2;0 0", "0.9s");
  }

  NS.props = Object.freeze({ drawMoodProps, drawTablet, drawMoodMotion });
})();
