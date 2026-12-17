import { useId, type ReactNode } from "react";
import { SCREEN_KIND, type ScreenKind } from "./officeActivity";
import { prefersReducedMotion } from "./roleMood";
import { useOfficePaint, type OfficeColors } from "./studioTheme";

/*
 * 电脑屏幕上的画面，跟着成员正在做的事换：在想、写东西、搜网页、跑命令、改文件、生图、
 * 问同事、交付、断开，排队时显示信封。画面在 96×56 的画布上画，再缩放进显示器。
 */

const CANVAS_WIDTH = 96;
const BAR_HEIGHT = 4;
const TYPE_FONT = 9;

export interface ScreenBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function Blink({ values, dur, begin }: { values: string; dur: string; begin?: string }) {
  return (
    <animate
      attributeName="opacity"
      values={values}
      dur={dur}
      begin={begin}
      repeatCount="indefinite"
    />
  );
}

function Bar({
  x,
  y,
  width,
  fill,
  children,
}: {
  x: number;
  y: number;
  width: number;
  fill: string;
  children?: ReactNode;
}) {
  return (
    <rect x={x} y={y} width={width} height={BAR_HEIGHT} rx={BAR_HEIGHT / 2} fill={fill}>
      {children}
    </rect>
  );
}

/** 一行字从无到有地写出来。 */
function Growing({ x, y, width, fill, begin, motion }: GrowingProps) {
  return (
    <Bar x={x} y={y} width={width} fill={fill}>
      {motion && (
        <animate
          attributeName="width"
          values={`0;${width};${width}`}
          keyTimes="0;0.4;1"
          dur="2.6s"
          begin={begin}
          repeatCount="indefinite"
        />
      )}
    </Bar>
  );
}

interface GrowingProps {
  x: number;
  y: number;
  width: number;
  fill: string;
  begin: string;
  motion: boolean;
}

const WRITING_LINES = [
  { y: 8, width: 70 },
  { y: 18, width: 82 },
  { y: 28, width: 58 },
  { y: 38, width: 76 },
];
const CHAT_DOTS = [53, 63, 73];

function background(kind: ScreenKind, c: OfficeColors): string {
  switch (kind) {
    case SCREEN_KIND.WRITING:
    case SCREEN_KIND.SEARCH:
    case SCREEN_KIND.EDIT:
    case SCREEN_KIND.CHAT:
      return c.screenOn;
    case SCREEN_KIND.TERMINAL:
    case SCREEN_KIND.BROKEN:
      return c.terminal;
    case SCREEN_KIND.IMAGE:
      return c.cloud;
    case SCREEN_KIND.SUBMIT:
      return c.progress;
    case SCREEN_KIND.QUEUED:
      return c.screenQueued;
    default:
      return c.screenOff;
  }
}

function ScreenBody({ kind, line }: { kind: ScreenKind; line: number }) {
  const { color: c } = useOfficePaint();
  const motion = !prefersReducedMotion();
  switch (kind) {
    case SCREEN_KIND.THINKING:
      return (
        <>
          <circle cx={48} cy={25} r={11} fill={c.crown} stroke={c.ink} strokeWidth={3}>
            {motion && <Blink values="0.25;0.25;1;1" dur="2.4s" />}
          </circle>
          <rect x={71} y={45} width={10} height={BAR_HEIGHT} fill={c.screenOn}>
            {motion && <Blink values="1;0;1" dur="1s" />}
          </rect>
        </>
      );
    case SCREEN_KIND.WRITING:
      return (
        <>
          {WRITING_LINES.map((row, index) => (
            <Growing
              key={row.y}
              x={6}
              {...row}
              fill={c.code}
              begin={`${index * 0.5}s`}
              motion={motion}
            />
          ))}
        </>
      );
    case SCREEN_KIND.SEARCH:
      return (
        <>
          <rect width={CANVAS_WIDTH} height={11} fill={c.paper} />
          <rect
            x={6}
            y={16}
            width={60}
            height={10}
            rx={5}
            fill={c.cloud}
            stroke={c.ink}
            strokeWidth={2}
          />
          <Bar x={6} y={32} width={52} fill={c.info} />
          <Bar x={6} y={41} width={70} fill={c.code} />
          <Bar x={6} y={49} width={44} fill={c.info} />
          <g>
            <circle cx={59} cy={27} r={7} fill="none" stroke={c.ink} strokeWidth={3} />
            <path d="M64 32l6 6" stroke={c.ink} strokeWidth={3} strokeLinecap="round" />
            {motion && (
              <animateTransform
                attributeName="transform"
                type="translate"
                values="0 0;24 10;6 18;0 0"
                dur="2.2s"
                repeatCount="indefinite"
              />
            )}
          </g>
        </>
      );
    case SCREEN_KIND.TERMINAL:
      return (
        <>
          <text
            x={5}
            y={12}
            fontFamily="Consolas, monospace"
            fontSize={TYPE_FONT}
            fill={c.terminalText}
          >
            PS&gt;
          </text>
          <Bar x={25} y={8} width={50} fill={c.terminalText} />
          <Bar x={5} y={19} width={70} fill={c.terminalDim}>
            {motion && <Blink values="0;1;1" dur="1.5s" />}
          </Bar>
          <Bar x={5} y={28} width={48} fill={c.terminalDim}>
            {motion && <Blink values="0;0;1" dur="1.5s" />}
          </Bar>
          <rect x={5} y={39} width={7} height={BAR_HEIGHT} fill={c.terminalText}>
            {motion && <Blink values="1;0;1" dur="0.8s" />}
          </rect>
        </>
      );
    case SCREEN_KIND.EDIT:
      return (
        <>
          <Bar x={6} y={7} width={60} fill={c.code} />
          <rect y={15} width={CANVAS_WIDTH} height={10} fill={c.diffDel} />
          <Bar x={6} y={18} width={52} fill={c.red} />
          <rect y={26} width={CANVAS_WIDTH} height={10} fill={c.diffAdd} />
          <Growing x={6} y={29} width={66} fill={c.progress} begin="0s" motion={motion} />
          <Bar x={6} y={41} width={54} fill={c.code} />
        </>
      );
    case SCREEN_KIND.IMAGE:
      return (
        <>
          <rect width={CANVAS_WIDTH} height={56} fill={c.canvas}>
            {motion && <Blink values="0.15;1;1" dur="3s" />}
          </rect>
          <circle cx={69} cy={18} r={10} fill={c.crown} />
          <path d="M0 56l26 -26l18 16l14 -12l38 22z" fill={c.canvasHill} />
        </>
      );
    case SCREEN_KIND.CHAT:
      return (
        <>
          <rect
            x={6}
            y={7}
            width={48}
            height={15}
            rx={6}
            fill={c.cloud}
            stroke={c.info}
            strokeWidth={2.5}
            strokeDasharray="5 3"
          />
          <Bar x={11} y={13} width={34} fill={c.info} />
          <rect x={37} y={29} width={52} height={16} rx={6} fill={c.infoSoft} />
          {CHAT_DOTS.map((cx, index) => (
            <circle key={cx} cx={cx} cy={37} r={2.6} fill={c.info}>
              {motion && <Blink values="0.3;1;0.3" dur="1.2s" begin={`${index * 0.2}s`} />}
            </circle>
          ))}
        </>
      );
    case SCREEN_KIND.SUBMIT:
      return (
        <>
          <circle cx={48} cy={28} r={17} fill={c.cloud} />
          <path
            d="M39 28l6 6l12 -13"
            fill="none"
            stroke={c.progress}
            strokeWidth={5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case SCREEN_KIND.BROKEN:
      return (
        <path
          d="M13 28h14l6 -12l8 24l6 -12h16"
          fill="none"
          stroke={c.red}
          strokeWidth={4}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {motion && <Blink values="1;0.3;1" dur="1s" />}
        </path>
      );
    case SCREEN_KIND.QUEUED:
      return (
        <path
          d="M28 12h40v30h-40zM28 12l20 15l20 -15"
          fill="none"
          stroke={c.ink}
          strokeWidth={line}
          strokeLinejoin="round"
        />
      );
    default:
      return null;
  }
}

/** 显示器里的屏幕：底色、裁在屏幕里的画面。 */
export function OfficeScreen({ kind, box }: { kind: ScreenKind; box: ScreenBox }) {
  const { color: c, outline } = useOfficePaint();
  const clipId = useId();
  const scale = box.width / CANVAS_WIDTH;
  return (
    <g>
      <rect
        x={box.x}
        y={box.y}
        width={box.width}
        height={box.height}
        rx={2}
        fill={background(kind, c)}
      />
      <defs>
        <clipPath id={clipId}>
          <rect x={box.x} y={box.y} width={box.width} height={box.height} rx={2} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g transform={`translate(${box.x} ${box.y}) scale(${scale})`}>
          <ScreenBody kind={kind} line={outline.strokeWidth / scale} />
        </g>
      </g>
    </g>
  );
}
