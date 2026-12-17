/**
 * 办公室场景的排布规则：整张场景是一张画布，宽 1000，随办公室栏等比缩放。
 * 最上面一排是负责人办公室、出口和茶水间；下面是开放工位区，
 * 一组工位坐三个人，一排放两组，人多了往下加一排。上下两层之间有一段楼梯。
 */
export const SEATS_PER_TABLE = 3;
export const TABLES_PER_ROW = 2;
/** 出口处最多画几个离开的人，再多只算进人数。 */
export const DOOR_SPOTS = 3;
/** 鱼缸里的鱼；每有一个人在摸鱼就少一条。 */
export const TANK_FISH = 2;

export const SCENE_WIDTH = 1000;
/** 上面一排房间的地面。 */
export const ROOM_FLOOR = 270;
/** 坐垫高度，桌面和它一样高，桌下露出一截小腿。 */
export const SEAT_Y = 470;
/** 第一排工位的地面。 */
export const DESK_FLOOR = SEAT_Y + 34;
/** 显示器上沿。 */
export const MONITOR_Y = SEAT_Y - 52;
/** 地面这条的高度，名牌写在上面。 */
export const FLOOR_DEPTH = 24;
/** 往下每多一排工位，场景加高这么多。 */
export const DESK_ROW_STEP = 150;

/** 顶部一排三个房间的横向范围。 */
export const LEAD_ROOM = { x: 20, width: 322 } as const;
export const EXIT_ROOM = { x: 374, width: 132 } as const;
export const PANTRY_ROOM = { x: 524, width: 460 } as const;
export const ROOM_TOP = 22;

/** 工位组的左端；一排两组。 */
export const POD_X = [52, 528] as const;
export const SEAT_STEP = 140;
export const POD_WIDTH = SEAT_STEP * SEATS_PER_TABLE;
export const DESK_THICKNESS = 8;

export const FIGURE_SIZE = { lead: 70, seat: 64, stand: 62, exit: 56 } as const;
/** 负责人坐在办公桌后的位置（角色画布左上角）。 */
export const LEAD_SEAT = { x: 158, y: 154 } as const;
/** 茶水间里站人的位置（角色中心）。 */
export const PANTRY_SPOT_X = [592, 722, 850] as const;
/** 墙上的任务看板。 */
export const WALL_BOARD = { x: 232, y: 292, width: 246, height: 116 } as const;

/** 楼梯：上口在出口和茶水间之间的过道，下口落在工位区。 */
export const STAIRS = {
  top: [530, ROOM_FLOOR],
  bottom: [770, DESK_FLOOR],
  steps: 10,
  railHeight: 40,
} as const;
export const STAIR_RUN = (STAIRS.bottom[0] - STAIRS.top[0]) / STAIRS.steps;
export const STAIR_RISE = (STAIRS.bottom[1] - STAIRS.top[1]) / STAIRS.steps;

type Point = readonly [number, number];

/** 从上层走到工位区时脚踩的点：每级踏板的中间连成一条斜线。 */
export const STAIR_PATH: readonly Point[] = [
  [STAIRS.top[0] - 6, STAIRS.top[1]],
  [STAIRS.top[0] + STAIR_RUN / 2, STAIRS.top[1]],
  [STAIRS.bottom[0] - STAIR_RUN / 2, STAIRS.top[1] + STAIR_RISE * (STAIRS.steps - 1)],
  [STAIRS.bottom[0] + 16, STAIRS.bottom[1]],
];

/** 角色画布里身体底边和脚底的位置（100×100 画布）。 */
const BODY_BOTTOM = 88;
const FOOT_BOTTOM = 110;

/** 站着的人在场景里的 y：脚底的黑线压在地面线上。 */
export function standingY(size: number, floor: number): number {
  return floor - (size / 100) * FOOT_BOTTOM;
}

/** 坐着的人在场景里的 y：身体底边落在坐垫上。 */
export function seatedY(size: number): number {
  return SEAT_Y - (size / 100) * BODY_BOTTOM;
}

export function tableCount(memberCount: number): number {
  return Math.max(1, Math.ceil(memberCount / SEATS_PER_TABLE));
}

export function deskRowCount(memberCount: number): number {
  return Math.ceil(tableCount(memberCount) / TABLES_PER_ROW);
}

export function sceneHeight(memberCount: number): number {
  return DESK_FLOOR + FLOOR_DEPTH + (deskRowCount(memberCount) - 1) * DESK_ROW_STEP;
}

/** 第几个工位（按成员顺序）在哪一排、左端在哪。 */
export function seatOf(index: number): { row: number; x: number } {
  const table = Math.floor(index / SEATS_PER_TABLE);
  return {
    row: Math.floor(table / TABLES_PER_ROW),
    x: POD_X[table % TABLES_PER_ROW] + (index % SEATS_PER_TABLE) * SEAT_STEP,
  };
}
