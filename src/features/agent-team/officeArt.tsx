import { useId } from "react";
import { fitText, textWidth } from "./sceneText";
import { useOfficePaint } from "./studioTheme";

/**
 * 办公室场景里反复用到的小件，坐标都是场景画布单位。
 * 颜色和统一线宽来自样式主题。
 */
const CHIP_PAD = 8;
const CHIP_HEIGHT = 20;
const CHIP_FONT = 12;
const SKYLINE = [
  [0.05, 0.45],
  [0.22, 0.3],
  [0.38, 0.55],
  [0.55, 0.38],
  [0.72, 0.6],
  [0.86, 0.42],
] as const;
const SKYLINE_ROWS = [0, 1, 2];

/** 房间门口的白底小标签。 */
export function SceneChip({
  x,
  y,
  text,
  maxWidth,
}: {
  x: number;
  y: number;
  text: string;
  maxWidth: number;
}) {
  const { color: c, outline } = useOfficePaint();
  const label = fitText(text, maxWidth - 2 * CHIP_PAD, CHIP_FONT);
  return (
    <g>
      <title>{text}</title>
      <rect
        x={x}
        y={y}
        width={textWidth(label, CHIP_FONT) + 2 * CHIP_PAD}
        height={CHIP_HEIGHT}
        rx={5}
        fill={c.cloud}
        {...outline}
      />
      <text x={x + CHIP_PAD} y={y + 14} fontSize={CHIP_FONT} fill={c.ink}>
        {label}
      </text>
    </g>
  );
}

export function SceneWindow({
  x,
  y,
  width,
  height,
  city = true,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  city?: boolean;
}) {
  const { color: c, outline } = useOfficePaint();
  const clipId = useId();
  const blockWidth = width * 0.15;
  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={x} y={y} width={width} height={height} />
        </clipPath>
      </defs>
      <rect x={x} y={y} width={width} height={height} fill={c.sky} />
      <g clipPath={`url(#${clipId})`}>
        <path
          d={`M${x + width * 0.12} ${y + height * 0.3}q6 -8 14 -4q6 -7 13 0q8 0 8 6H${x + width * 0.12}Z`}
          fill={c.cloud}
          {...outline}
        />
        {city &&
          SKYLINE.map(([left, tall]) => {
            const bx = x + width * left;
            const by = y + height * (1 - tall);
            return (
              <g key={left}>
                <rect x={bx} y={by} width={blockWidth} height={y + height - by} fill={c.city} />
                {SKYLINE_ROWS.flatMap((row) =>
                  [0.25, 0.58].map((at) => (
                    <rect
                      key={`${row}-${at}`}
                      x={bx + blockWidth * at}
                      y={by + 6 + row * 12}
                      width={blockWidth * 0.18}
                      height={5}
                      fill={c.cityLight}
                    />
                  )),
                )}
              </g>
            );
          })}
      </g>
      <path
        d={`M${x + width / 2} ${y}V${y + height}M${x} ${y + height / 2}H${x + width}`}
        {...outline}
      />
      <rect x={x} y={y} width={width} height={height} fill="none" {...outline} />
      <rect x={x - 4} y={y + height} width={width + 8} height={6} fill={c.floor} {...outline} />
    </g>
  );
}

/** 地上的盆栽，`floor` 是花盆底。 */
export function ScenePlant({ x, floor, height }: { x: number; floor: number; height: number }) {
  const { color: c, outline } = useOfficePaint();
  const leafY = floor - 22 - height / 2;
  return (
    <g>
      <ellipse
        cx={x - 8}
        cy={leafY}
        rx={8}
        ry={height / 2}
        transform={`rotate(-18 ${x - 8} ${leafY})`}
        fill={c.leaf}
        {...outline}
      />
      <ellipse
        cx={x + 8}
        cy={leafY - 2}
        rx={8}
        ry={height / 2 + 4}
        transform={`rotate(16 ${x + 8} ${leafY - 2})`}
        fill={c.leaf}
        {...outline}
      />
      <path
        d={`M${x - 14} ${floor - 26}H${x + 14}L${x + 11} ${floor}H${x - 11}Z`}
        fill={c.red}
        {...outline}
      />
    </g>
  );
}

export function Pendant({
  x,
  top,
  length,
  shade,
}: {
  x: number;
  top: number;
  length: number;
  shade: string;
}) {
  const { outline } = useOfficePaint();
  const bottom = top + length;
  return (
    <g>
      <path d={`M${x} ${top}V${bottom}`} {...outline} />
      <path
        d={`M${x - 18} ${bottom + 14}L${x - 12} ${bottom}H${x + 12}L${x + 18} ${bottom + 14}Z`}
        fill={shade}
        {...outline}
      />
    </g>
  );
}

export function Sticky({ x, y, fill, tilt }: { x: number; y: number; fill: string; tilt: number }) {
  const { outline } = useOfficePaint();
  return (
    <rect
      x={x}
      y={y}
      width={22}
      height={18}
      rx={1.5}
      fill={fill}
      transform={`rotate(${tilt} ${x + 11} ${y + 9})`}
      {...outline}
    />
  );
}
