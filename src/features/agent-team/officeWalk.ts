/**
 * 办公室里走路：去哪儿站、怎么走过去。坐标是场景画布单位，`Spot` 是（站立时身体中心的 x，脚踩的地面）。
 * 上下两层之间只能走楼梯；工位区第二排以下没有楼梯，那里的人不离开工位。
 */
import {
  DESK_FLOOR,
  DESK_ROW_STEP,
  LEAD_SEAT,
  ROOM_FLOOR,
  SCENE_WIDTH,
  STAIR_PATH,
  standingY,
} from "./officeSceneLayout";

export type Spot = readonly [x: number, floor: number];

/** 走路速度，场景单位每秒。 */
export const WALK_SPEED = 120;
/** 站在工位椅子右边（离开 / 回来的位置），以及站在别人椅子旁边说话的位置。 */
const SEAT_STAND_OFFSET = 112;
const BESIDE_OFFSET = 156;
const WANDER_MARGIN = 70;

export const LEAD_STAND: Spot = [LEAD_SEAT.x + 85, ROOM_FLOOR];
/** 成员进负责人办公室提问时站的位置：办公桌右边。 */
export const LEAD_VISIT: Spot = [LEAD_SEAT.x + 150, ROOM_FLOOR];

export function deskFloor(row: number): number {
  return DESK_FLOOR + row * DESK_ROW_STEP;
}

export function seatStand(seatX: number, row: number): Spot {
  return [seatX + SEAT_STAND_OFFSET, deskFloor(row)];
}

export function besideSeat(seatX: number, row: number): Spot {
  return [seatX + BESIDE_OFFSET, deskFloor(row)];
}

export function wanderSpot(random: () => number): Spot {
  return [WANDER_MARGIN + random() * (SCENE_WIDTH - 2 * WANDER_MARGIN), DESK_FLOOR];
}

/** 站着的角色画布左上角。 */
export function standAt([x, floor]: Spot, size: number): { x: number; y: number } {
  return { x: x - size / 2, y: standingY(size, floor) };
}

/** 角色此刻踩在哪一层：脚底在两层中间以上算上层。 */
export function floorAt(y: number, size: number): number {
  return y + (size / 100) * 110 > (ROOM_FLOOR + DESK_FLOOR) / 2 ? DESK_FLOOR : ROOM_FLOOR;
}

/** 从脚下这一层走到目标点经过的点；跨层时先走楼梯。 */
export function route(fromFloor: number, to: Spot): Spot[] {
  const [, toFloor] = to;
  if (fromFloor === ROOM_FLOOR && toFloor !== ROOM_FLOOR) return [...STAIR_PATH, to];
  if (fromFloor !== ROOM_FLOOR && toFloor === ROOM_FLOOR)
    return [...STAIR_PATH].reverse().concat([to]);
  return [to];
}

export interface Position {
  x: number;
  y: number;
}

/**
 * 沿一串点匀速走过去，每帧回调新位置。`alive` 变假就停在半路；返回是否走到了。
 * 没有动画（减少动态效果、测试环境）时直接到终点。
 */
export function animateWalk(
  from: Position,
  points: Position[],
  onFrame: (position: Position) => void,
  alive: () => boolean,
  motion: boolean,
): Promise<boolean> {
  const last = points.at(-1);
  if (!last) return Promise.resolve(alive());
  if (!motion || typeof requestAnimationFrame !== "function") {
    onFrame(last);
    return Promise.resolve(alive());
  }
  return new Promise((resolve) => {
    let start = from;
    let index = 0;
    let startedAt = performance.now();
    const step = (now: number) => {
      if (!alive()) return resolve(false);
      const target = points[index];
      const duration = (Math.hypot(target.x - start.x, target.y - start.y) / WALK_SPEED) * 1000;
      const k = duration > 0 ? Math.min(1, (now - startedAt) / duration) : 1;
      onFrame({ x: start.x + (target.x - start.x) * k, y: start.y + (target.y - start.y) * k });
      if (k >= 1) {
        index += 1;
        if (index >= points.length) return resolve(true);
        start = target;
        startedAt = now;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
