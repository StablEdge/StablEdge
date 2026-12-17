import { Fish } from "./MoodProps";
import { Pendant, SceneWindow } from "./officeArt";
import { PANTRY_ROOM, ROOM_FLOOR, ROOM_TOP, TANK_FISH } from "./officeSceneLayout";
import { prefersReducedMotion } from "./roleMood";
import { useOfficePaint, useStudioTheme } from "./studioTheme";

/** 茶水间的墙、柜子、窗、吊灯、咖啡机、鱼缸、微波炉和冰箱；来这儿的人由 `FloorActors` 画。 */
const TILE = { y: 158, height: 64 };
const COUNTER_TOP = 222;
const TANK_SWIMS = [
  { at: "translate(646 186)", values: "-14 0;20 -3;-14 0", dur: "4s" },
  { at: "translate(684 204) scale(-0.8 0.8)", values: "10 0;-20 1;10 0", dur: "5s" },
].slice(0, TANK_FISH);
const TILE_COLUMNS = Array.from({ length: 15 }, (_, index) => 565 + index * 25);
const KNOBS = [600, 620, 670, 690];
const DRAWER_KNOBS = [654, 674, 782, 802];

/** `fishTaken`：正在摸鱼的人数，每人从鱼缸里拿走一条。 */
export function Pantry({ fishTaken }: { fishTaken: number }) {
  const { color: c, outline } = useOfficePaint();
  const { face } = useStudioTheme();
  const line = outline.strokeWidth;
  const grout = { stroke: c.paper, strokeWidth: line / 2 };
  const motion = !prefersReducedMotion();
  const fishLeft = Math.max(0, TANK_FISH - fishTaken);
  const { x, width } = PANTRY_ROOM;
  const tileBottom = TILE.y + TILE.height;
  return (
    <g aria-hidden>
      <rect
        x={x}
        y={ROOM_TOP}
        width={width}
        height={ROOM_FLOOR - ROOM_TOP}
        fill={c.pantryWall}
        {...outline}
      />
      <rect x={x} y={ROOM_TOP} width={width} height={12} fill={c.metal} {...outline} />
      <rect x={540} y={52} width={210} height={64} fill={c.wood} {...outline} />
      <path d="M610 52V116M680 52V116" {...outline} />
      {KNOBS.map((knob) => (
        <circle key={knob} cx={knob} cy={98} r={3} fill={c.gold} />
      ))}
      <SceneWindow x={782} y={48} width={120} height={72} />
      <Pendant x={640} top={34} length={70} shade={c.floor} />

      <rect x={540} y={TILE.y} width={380} height={TILE.height} fill={c.tile} {...outline} />
      {TILE_COLUMNS.map((column) => (
        <path key={column} d={`M${column} ${TILE.y}V${tileBottom}`} {...grout} />
      ))}
      <path d={`M540 ${TILE.y + 21}H920M540 ${TILE.y + 42}H920`} {...grout} />

      <rect x={550} y={166} width={40} height={56} rx={4} fill={c.metal} {...outline} />
      <rect x={558} y={176} width={24} height={10} fill={c.ink} />
      <circle cx={584} cy={196} r={3} fill={c.red} />
      <rect x={562} y={204} width={16} height={16} rx={2} fill={c.paper} {...outline} />

      <rect x={604} y={170} width={112} height={52} rx={3} fill={c.water} {...outline} />
      <rect x={608} y={210} width={104} height={9} fill={c.sand} />
      <path
        d="M622 214q-5 -8 0 -14t0 -12M700 214q5 -8 0 -13"
        fill="none"
        stroke={c.leaf}
        strokeWidth={line + 1}
        strokeLinecap="round"
      />
      {TANK_SWIMS.slice(0, fishLeft).map((swim) => (
        <g key={swim.at} transform={swim.at}>
          {motion && (
            <animateTransform
              attributeName="transform"
              type="translate"
              additive="sum"
              values={swim.values}
              dur={swim.dur}
              repeatCount="indefinite"
            />
          )}
          <Fish face={face} body={c.fish} fin={c.red} />
        </g>
      ))}
      <circle cx={682} cy={182} r={2.5} fill={c.cloud} />
      <circle cx={686} cy={175} r={1.8} fill={c.cloud} />

      <rect x={732} y={184} width={66} height={38} rx={3} fill={c.cloud} {...outline} />
      <rect x={738} y={190} width={40} height={26} rx={2} fill={c.screenOff} />
      <circle cx={788} cy={196} r={2.5} fill={c.ink} />
      <circle cx={788} cy={208} r={2.5} fill={c.ink} />
      <rect x={808} y={202} width={18} height={20} rx={2} fill={c.red} {...outline} />
      <path d="M826 206q7 0 7 6t-7 6" fill="none" {...outline} />
      <circle cx={848} cy={214} r={7} fill={c.leaf} {...outline} />
      <rect x={842} y={214} width={12} height={8} fill={c.paper} {...outline} />

      <rect x={530} y={COUNTER_TOP} width={398} height={10} fill={c.woodDark} {...outline} />
      <rect
        x={536}
        y={COUNTER_TOP + 10}
        width={386}
        height={ROOM_FLOOR - COUNTER_TOP - 10}
        fill={c.wood}
        {...outline}
      />
      <path
        d={`M664 ${COUNTER_TOP + 10}V${ROOM_FLOOR}M792 ${COUNTER_TOP + 10}V${ROOM_FLOOR}`}
        {...outline}
      />
      {DRAWER_KNOBS.map((knob) => (
        <circle key={knob} cx={knob} cy={251} r={3} fill={c.gold} />
      ))}

      <rect x={932} y={90} width={44} height={ROOM_FLOOR - 90} rx={4} fill={c.cloud} {...outline} />
      <path d="M932 156H976M942 110V140M942 170V210" {...outline} />
      <rect x={938} y={98} width={10} height={8} fill={c.red} {...outline} />
      <rect x={954} y={98} width={10} height={8} fill={c.gold} {...outline} />
    </g>
  );
}
