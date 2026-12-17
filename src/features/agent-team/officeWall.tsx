import { SceneWindow, ScenePlant } from "./officeArt";
import {
  DESK_FLOOR,
  DESK_ROW_STEP,
  FLOOR_DEPTH,
  MONITOR_Y,
  ROOM_FLOOR,
  SCENE_WIDTH,
} from "./officeSceneLayout";
import { useOfficePaint } from "./studioTheme";

/** 开放工位区的墙和地面；墙面不铺底色，只画物件。坐标是场景画布单位。 */
const WINDOW = { y: MONITOR_Y - 104, width: 170, height: 84 };
const WINDOW_X = [40, 792];
const COOLER = { x: 482, width: 34, height: 86 };
const CABINET = { x: 966, width: 30, height: 70 };

/** 顶上的横梁和水管、房间地面、每排工位的地面。 */
export function OfficeStructure({ rows }: { rows: number }) {
  const { color: c, outline } = useOfficePaint();
  return (
    <g aria-hidden>
      <rect width={SCENE_WIDTH} height={14} fill={c.ink} />
      <rect y={4} width={SCENE_WIDTH} height={6} fill={c.pipe} />
      <rect y={ROOM_FLOOR} width={SCENE_WIDTH} height={16} fill={c.floor} {...outline} />
      {Array.from({ length: rows }, (_, row) => (
        <rect
          key={row}
          y={DESK_FLOOR + row * DESK_ROW_STEP}
          width={SCENE_WIDTH}
          height={FLOOR_DEPTH}
          fill={c.floor}
          {...outline}
        />
      ))}
    </g>
  );
}

/** 工位区墙上两扇窗；中间是楼梯和任务看板。 */
export function WallWindows() {
  return (
    <g aria-hidden>
      {WINDOW_X.map((x) => (
        <SceneWindow key={x} x={x} y={WINDOW.y} width={WINDOW.width} height={WINDOW.height} />
      ))}
    </g>
  );
}

/** 第一排工位两头和中间的摆件：绿植、饮水机、文件柜。 */
export function DeskRowFurniture() {
  const { color: c, outline } = useOfficePaint();
  const coolerTop = DESK_FLOOR - COOLER.height;
  const cabinetTop = DESK_FLOOR - CABINET.height;
  const { x } = COOLER;
  return (
    <g aria-hidden>
      <ScenePlant x={24} floor={DESK_FLOOR} height={48} />
      <rect
        x={x}
        y={coolerTop}
        width={COOLER.width}
        height={COOLER.height}
        rx={3}
        fill={c.cloud}
        {...outline}
      />
      <path
        d={`M${x + 6} ${coolerTop}V${coolerTop - 22}Q${x + 17} ${coolerTop - 34} ${x + 28} ${coolerTop - 22}V${coolerTop}Z`}
        fill={c.water}
        {...outline}
      />
      <rect x={x + 10} y={coolerTop + 24} width={14} height={10} rx={2} fill={c.red} {...outline} />
      <rect
        x={x + 8}
        y={coolerTop + 60}
        width={18}
        height={18}
        rx={2}
        fill={c.paper}
        {...outline}
      />
      <rect
        x={CABINET.x}
        y={cabinetTop}
        width={CABINET.width}
        height={CABINET.height}
        rx={2}
        fill={c.metal}
        {...outline}
      />
      <path
        d={`M${CABINET.x} ${cabinetTop + 35}H${CABINET.x + CABINET.width}M${CABINET.x + 9} ${cabinetTop + 16}H${CABINET.x + 21}M${CABINET.x + 9} ${cabinetTop + 52}H${CABINET.x + 21}`}
        {...outline}
      />
    </g>
  );
}
