import { describe, expect, it } from "vitest";
import {
  DESK_FLOOR,
  DESK_ROW_STEP,
  deskRowCount,
  FLOOR_DEPTH,
  POD_X,
  ROOM_FLOOR,
  sceneHeight,
  SEAT_STEP,
  SEAT_Y,
  seatedY,
  seatOf,
  STAIR_PATH,
  standingY,
} from "./officeSceneLayout";
import { fitText, textWidth } from "./sceneText";

describe("officeSceneLayout", () => {
  it("一排两组工位、一组三人，人多了往下加一排，场景跟着变高", () => {
    expect(deskRowCount(0)).toBe(1);
    expect(deskRowCount(6)).toBe(1);
    expect(deskRowCount(7)).toBe(2);
    expect(sceneHeight(6)).toBe(DESK_FLOOR + FLOOR_DEPTH);
    expect(sceneHeight(12)).toBe(DESK_FLOOR + FLOOR_DEPTH + DESK_ROW_STEP);
  });

  it("工位按成员顺序排：一组三个、一排两组，第七个人坐到第二排", () => {
    expect(seatOf(0)).toEqual({ row: 0, x: POD_X[0] });
    expect(seatOf(4)).toEqual({ row: 0, x: POD_X[1] + SEAT_STEP });
    expect(seatOf(6)).toEqual({ row: 1, x: POD_X[0] });
  });

  it("楼梯从上层地面走到工位区地面", () => {
    expect(STAIR_PATH[0][1]).toBe(ROOM_FLOOR);
    expect(STAIR_PATH.at(-1)?.[1]).toBe(DESK_FLOOR);
  });

  it("站着的人脚踩地面，坐着的人身体底边落在坐垫上", () => {
    expect(standingY(62, ROOM_FLOOR) + 0.62 * 110).toBe(ROOM_FLOOR);
    expect(seatedY(64) + 0.64 * 88).toBeCloseTo(SEAT_Y);
  });

  it("名字放不下就截短加省略号", () => {
    expect(fitText("资料员", 100, 11)).toBe("资料员");
    const fitted = fitText("一个名字特别特别长的角色", 60, 11);
    expect(fitted.endsWith("…")).toBe(true);
    expect(textWidth(fitted, 11)).toBeLessThanOrEqual(60);
  });
});
