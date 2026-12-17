import { LIMB_POSE } from "./limbPoses";
import { ActorFigure } from "./OfficeActors";
import { SceneWindow } from "./officeArt";
import type { ActorView } from "./officeDirectorTypes";
import type { ScreenKind } from "./officeActivity";
import { OfficeScreen } from "./officeScreens";
import {
  DOOR_SPOTS,
  EXIT_ROOM,
  FIGURE_SIZE,
  LEAD_ROOM,
  LEAD_SEAT,
  ROOM_FLOOR,
  ROOM_TOP,
  standingY,
} from "./officeSceneLayout";
import { RoleFace } from "./RoleFace";
import type { RoleAppearance } from "./roleAppearance";
import { ROLE_MOOD } from "./roleMood";
import { useOfficePaint } from "./studioTheme";

/** 顶部一排的负责人办公室和出口，坐标是场景画布单位。 */
const BOOKS = [
  { x: 262, y: 62, height: 26, tone: "red" },
  { x: 272, y: 66, height: 22, tone: "desk" },
  { x: 282, y: 60, height: 28, tone: "leaf" },
  { x: 266, y: 102, height: 22, tone: "gold" },
  { x: 276, y: 98, height: 26, tone: "red" },
] as const;
const LEAD_SCREEN = { x: 71, y: 183, width: 56, height: 32 };
const DESK_TOP = 222;
/** 离开的人站在门前，第一个站中间、画在最前面。 */
const DEPARTED_X = [412, 380, 444].slice(0, DOOR_SPOTS);

/** 负责人办公室：墙、窗、证书、书架和皮椅；负责人坐着时画在椅子上，起身出去时椅子空着。 */
export function LeadOffice({
  appearance,
  view,
  screen,
}: {
  appearance: RoleAppearance | undefined;
  view: ActorView | undefined;
  screen: ScreenKind;
}) {
  const { color: c, outline } = useOfficePaint();
  const { x, width } = LEAD_ROOM;
  return (
    <g aria-hidden>
      <rect
        x={x}
        y={ROOM_TOP}
        width={width}
        height={ROOM_FLOOR - ROOM_TOP}
        fill={c.leadWall}
        {...outline}
      />
      <rect x={x} y={ROOM_TOP} width={width} height={12} fill={c.metal} {...outline} />
      <rect x={x} y={34} width={10} height={ROOM_FLOOR - 34} fill={c.metal} {...outline} />
      <rect
        x={x + width - 10}
        y={34}
        width={10}
        height={ROOM_FLOOR - 34}
        fill={c.metal}
        {...outline}
      />
      <SceneWindow x={48} y={94} width={96} height={44} city={false} />
      <rect x={164} y={92} width={44} height={30} fill={c.cloud} {...outline} />
      <path d="M172 102H200M172 110H192" {...outline} />
      <circle cx={198} cy={115} r={4} fill={c.red} {...outline} />

      <rect x={250} y={44} width={76} height={140} fill={c.woodDark} {...outline} />
      <rect x={256} y={50} width={64} height={128} fill={c.wood} />
      <path d="M256 88H320M256 124H320M256 160H320" {...outline} />
      {BOOKS.map((book) => (
        <rect
          key={`${book.x}-${book.y}`}
          x={book.x}
          y={book.y}
          width={8}
          height={book.height}
          fill={c[book.tone]}
          {...outline}
        />
      ))}
      <path d="M292 160V146H310V160M296 146Q301 136 306 146" fill={c.gold} {...outline} />
      <circle cx={276} cy={148} r={9} fill={c.leaf} {...outline} />
      <rect x={270} y={150} width={12} height={10} fill={c.red} {...outline} />

      <rect x={150} y={120} width={92} height={104} rx={20} fill={c.leather} {...outline} />
      <circle cx={170} cy={140} r={2.5} fill={c.ink} />
      <circle cx={222} cy={140} r={2.5} fill={c.ink} />
      {appearance && view?.seated && (
        <ActorFigure appearance={appearance} view={view} x={LEAD_SEAT.x} y={LEAD_SEAT.y} crown />
      )}

      <rect x={66} y={178} width={66} height={44} rx={4} fill={c.monitor} {...outline} />
      <OfficeScreen kind={screen} box={LEAD_SCREEN} />
      <rect x={160} y={216} width={34} height={6} rx={1.5} fill={c.floor} {...outline} />
      <rect x={212} y={206} width={12} height={16} rx={2} fill={c.red} {...outline} />
      <path d="M292 222V200L300 192" fill="none" {...outline} />
      <path d="M294 184L314 192L304 202Z" fill={c.gold} {...outline} />
      <rect x={44} y={DESK_TOP} width={276} height={10} fill={c.woodDark} {...outline} />
      <rect
        x={52}
        y={DESK_TOP + 10}
        width={260}
        height={ROOM_FLOOR - DESK_TOP - 10}
        fill={c.wood}
        {...outline}
      />
      <path
        d={`M140 ${DESK_TOP + 10}V${ROOM_FLOOR}M224 ${DESK_TOP + 10}V${ROOM_FLOOR}`}
        {...outline}
      />
      <rect x={164} y={242} width={36} height={9} rx={1.5} fill={c.gold} {...outline} />
      <circle cx={96} cy={251} r={3} fill={c.gold} {...outline} />
      <circle cx={268} cy={251} r={3} fill={c.gold} {...outline} />
    </g>
  );
}

/** 出口：门关着，离开的人抱着纸箱站在门前。 */
export function ExitDoor({ departed }: { departed: RoleAppearance[] }) {
  const { color: c, outline } = useOfficePaint();
  const line = outline.strokeWidth;
  const { x, width } = EXIT_ROOM;
  const sign = {
    fill: "none",
    stroke: c.cloud,
    strokeWidth: line,
    strokeLinecap: "round",
    strokeLinejoin: "round",
  } as const;
  const people = departed.slice(0, DEPARTED_X.length);
  return (
    <g aria-hidden>
      <rect x={384} y={88} width={74} height={22} rx={3} fill={c.exitSign} {...outline} />
      <circle cx={398} cy={94} r={2.6} fill={c.cloud} />
      <path
        d="M398 97L401 102L396 107M401 102L405 107M396 99L403 98M418 99H446M440 93L446 99L440 105"
        {...sign}
      />
      <rect x={x} y={118} width={width} height={ROOM_FLOOR - 118} fill={c.metal} {...outline} />
      {[382, 440].map((left) => (
        <g key={left}>
          <rect x={left} y={126} width={58} height={ROOM_FLOOR - 126} fill={c.door} {...outline} />
          <rect x={left + 12} y={140} width={34} height={44} rx={2} fill={c.glass} {...outline} />
          <path d={`M${left + 18} 148L${left + 28} 142`} {...sign} />
          <rect x={left + 8} y={206} width={44} height={8} rx={3} fill={c.gold} {...outline} />
        </g>
      ))}
      <rect
        x={x + 4}
        y={ROOM_FLOOR - 6}
        width={width - 8}
        height={6}
        rx={2}
        fill={c.mat}
        {...outline}
      />
      {people
        .map((appearance, index) => (
          <RoleFace
            key={index}
            appearance={appearance}
            mood={ROLE_MOOD.LEFT}
            pose={LIMB_POSE.CARRY}
            animated
            outlined
            frame={{
              x: DEPARTED_X[index],
              y: standingY(FIGURE_SIZE.exit, ROOM_FLOOR),
              size: FIGURE_SIZE.exit,
              line,
            }}
          />
        ))
        .reverse()}
    </g>
  );
}
