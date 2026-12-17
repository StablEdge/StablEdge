/*
 * 扁平渲染器：把外观画成内联 SVG，画法照 src/features/agent-team/RoleFace.tsx 与 RoleLimbs.tsx：
 * 形状填色、rounded 形状加同色描边，五官按 shape.face 平移缩放再乘 featureScale，
 * 手脚的黑线在身体后面、圆球手在道具前面。以后加别的渲染器（比如 3D），只要提供同样的
 * renderPet(appearance, options) 并返回一个 DOM 元素，其余模块不用改。
 */
(() => {
  const NS = (window.DeskPet = window.DeskPet || {});
  const C = NS.C;
  const R = NS.roleData;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const VIEW_BOX = "0 0 100 100";

  function el(tag, attrs = {}, parent = null) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) {
      if (value !== undefined && value !== null) node.setAttribute(key, String(value));
    }
    if (parent) parent.append(node);
    return node;
  }

  /** 不认识的 id 回落第一项，和 roleAppearance.ts 的 shapeById / colorById 一致。 */
  function shapeById(id) {
    return R.SHAPES.find((shape) => shape.id === id) || R.SHAPES[0];
  }

  function colorById(id) {
    return (R.COLORS.find((color) => color.id === id) || R.COLORS[0]).value;
  }

  function withMood(appearance, mood) {
    return mood && R.MOOD_FACE[mood] ? { ...appearance, ...R.MOOD_FACE[mood] } : { ...appearance };
  }

  function paintAttrs(paint, face) {
    const stroke = { stroke: face.ink, "stroke-linecap": "round", "stroke-linejoin": "round" };
    switch (paint) {
      case "white":
        return { fill: face.white };
      case "tongue":
        return { fill: face.tongue };
      case "line":
        return { ...stroke, fill: "none", "stroke-width": face.lineWidth };
      case "hairline":
        return { ...stroke, fill: "none", "stroke-width": R.STROKES.hairline };
      case "whiteOutlined":
        return { ...stroke, fill: face.white, "stroke-width": R.STROKES.outlinedPart };
      default:
        return { fill: face.ink };
    }
  }

  function drawPrimitive(parent, part, face, className) {
    const attrs = { ...paintAttrs(part.paint, face), class: className };
    if (part.circle) {
      const [cx, cy, r] = part.circle;
      return el("circle", { cx, cy, r, ...attrs }, parent);
    }
    if (part.ellipse) {
      const [cx, cy, rx, ry] = part.ellipse;
      return el("ellipse", { cx, cy, rx, ry, ...attrs }, parent);
    }
    if (part.rect) {
      const [x, y, width, height, rx] = part.rect;
      return el("rect", { x, y, width, height, rx, ...attrs }, parent);
    }
    return el("path", { d: part.d, ...attrs }, parent);
  }

  /** 眼白上的黑圆点是眼珠，打上类名供 lookAt 平移；没有眼白的眼睛整组平移。 */
  function drawEyes(parent, part, face) {
    const hasWhites = part.some((primitive) => primitive.paint === "white");
    for (const primitive of part) {
      const pupil = hasWhites && primitive.paint === "ink" && primitive.circle;
      drawPrimitive(parent, primitive, face, pupil ? C.CLASS.PUPIL : undefined);
    }
  }

  function drawLimbsBehind(parent, pose, face) {
    const group = el(
      "g",
      {
        fill: "none",
        stroke: face.ink,
        "stroke-width": face.limbWidth,
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      },
      parent,
    );
    for (const d of [...pose.legs, ...pose.arms]) el("path", { d }, group);
  }

  function drawHands(parent, pose, color, face) {
    for (const [cx, cy] of pose.hands) {
      el(
        "circle",
        { cx, cy, r: face.handRadius, fill: color, stroke: face.ink, "stroke-width": R.STROKES.handEdge },
        parent,
      );
    }
  }

  /**
   * options：mood（表情包 id）、pose（站姿 id，不给就不画手脚）、tablet（0–100，端 iPad 代替道具）、
   * animated（道具和身体的小动作）、label（给了就当图片读出来，否则对读屏隐藏）。
   */
  function renderPet(appearance, options = {}) {
    const { mood = null, pose = null, tablet = null, animated = false, label = "" } = options;
    const face = R.FACE_STYLE;
    const look = withMood(appearance, mood);
    const shape = shapeById(look.shape);
    const color = colorById(look.color);
    const stroke = shape.rounded ? R.STROKES.rounded : null;
    const poseDef = pose ? R.LIMB_POSES[pose] : null;
    const svg = el("svg", {
      viewBox: VIEW_BOX,
      overflow: "visible",
      role: label ? "img" : undefined,
      "aria-label": label || undefined,
      "aria-hidden": label ? undefined : "true",
      "data-shape": shape.id,
      "data-color": look.color,
      "data-eyes": look.eyes,
      "data-mouth": look.mouth,
      "data-mood": mood || "",
      "data-pose": pose || "",
    });
    const root = el("g", {}, svg);
    const body = el("g", {}, root);
    if (animated && mood) NS.props.drawMoodMotion(body, mood);
    if (poseDef) drawLimbsBehind(body, poseDef, face);
    const fill = el(
      "g",
      { fill: color, stroke: stroke ? color : undefined, "stroke-width": stroke, "stroke-linejoin": "round" },
      body,
    );
    for (const d of shape.paths) el("path", { d }, fill);
    const scale = shape.face.scale * face.featureScale;
    const faceGroup = el("g", { transform: `translate(${shape.face.x} ${shape.face.y}) scale(${scale})` }, body);
    const eyesLook = el("g", { class: C.CLASS.EYES_LOOK }, faceGroup);
    const eyes = el("g", { class: C.CLASS.EYES }, eyesLook);
    drawEyes(eyes, R.EYE_PARTS[look.eyes] || R.EYE_PARTS[R.EYE_IDS[0]], face);
    for (const part of R.MOUTH_PARTS[look.mouth] || []) drawPrimitive(faceGroup, part, face);
    if (tablet !== null && tablet !== undefined) {
      NS.props.drawTablet(root, { progress: tablet, animated });
    } else if (mood) {
      NS.props.drawMoodProps(root, mood, { animated, hand: poseDef ? poseDef.hands[1] : undefined });
    }
    if (poseDef) drawHands(root, poseDef, color, face);
    return svg;
  }

  /** 眼珠朝屏幕坐标 (x, y) 看过去。 */
  function lookAt(svg, x, y) {
    if (!svg) return;
    const box = svg.getBoundingClientRect();
    const dx = x - (box.left + box.width / 2);
    const dy = y - (box.top + box.height * C.EYE_LINE_RATIO);
    const length = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, length / C.LOOK_DISTANCE_DIVISOR);
    const pupils = svg.querySelectorAll(`.${C.CLASS.PUPIL}`);
    const travel = (pupils.length ? C.PUPIL_TRAVEL : C.EYES_TRAVEL) * reach;
    const shift = `translate(${((dx / length) * travel).toFixed(2)} ${((dy / length) * travel).toFixed(2)})`;
    if (pupils.length) for (const pupil of pupils) pupil.setAttribute("transform", shift);
    else svg.querySelector(`.${C.CLASS.EYES_LOOK}`)?.setAttribute("transform", shift);
  }

  function resetLook(svg) {
    if (!svg) return;
    for (const node of svg.querySelectorAll(`.${C.CLASS.PUPIL}, .${C.CLASS.EYES_LOOK}`)) {
      node.removeAttribute("transform");
    }
  }

  NS.render = Object.freeze({ SVG_NS, el, renderPet, withMood, shapeById, colorById, lookAt, resetLook });
})();
