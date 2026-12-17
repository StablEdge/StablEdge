import { describe, expect, it } from "vitest";
import type { ColleagueBrief } from "../../../components/Chat/colleagueMentions";
import {
  applyExclusion,
  clampActive,
  deliverableParties,
  filterParties,
  moveActive,
  partyFromColleague,
  partyFromLocal,
} from "./partyModel";

const BASE: ColleagueBrief = {
  user_uuid: "u-1",
  company_user_uuid: "cu-1",
  username: "zhangsan",
  real_name: "张三",
};

describe("partyFromColleague", () => {
  it("显示名按 real_name → nickname → username", () => {
    expect(partyFromColleague(BASE).name).toBe("张三");
    expect(partyFromColleague({ ...BASE, real_name: "", nickname: "小张" }).name).toBe("小张");
    expect(partyFromColleague({ ...BASE, real_name: "" }).name).toBe("zhangsan");
  });

  it("副标题只用 org_hint（映射 department_name），没有部门时不拿 @username 兜底", () => {
    expect(partyFromColleague({ ...BASE, department_name: " 研发部 " }).subtitle).toBe("研发部");
    expect(partyFromColleague(BASE).subtitle).toBeNull();
    expect(partyFromColleague({ ...BASE, department_name: "  " }).subtitle).toBeNull();
  });

  it("没有 user_uuid 时用 username 做列表键，且不算可投递", () => {
    const party = partyFromColleague({ ...BASE, user_uuid: "" });
    expect(party.id).toBe("zhangsan");
    expect(deliverableParties([party])).toEqual([]);
  });
});

describe("partyFromLocal", () => {
  it("部门映射为副标题，名字原样使用", () => {
    expect(partyFromLocal({ user_uuid: "a", name: "Alice", department: "Sales" })).toMatchObject({
      id: "a",
      name: "Alice",
      subtitle: "Sales",
      avatar_url: null,
    });
    expect(partyFromLocal({ user_uuid: "b", name: "Bob", department: null }).subtitle).toBeNull();
  });
});

describe("applyExclusion", () => {
  const parties = ["me", "a", "b"].map((id) => partyFromLocal({ user_uuid: id, name: id }));

  it("排除自己", () => {
    const ids = applyExclusion(parties, { excludeSelf: true, selfUuid: "me" }).map((p) => p.id);
    expect(ids).toEqual(["a", "b"]);
  });

  it("excludeSelf=false 时保留自己", () => {
    expect(applyExclusion(parties, { excludeSelf: false, selfUuid: "me" })).toHaveLength(3);
  });

  it("排除指定人，与排除自己可叠加", () => {
    const ids = applyExclusion(parties, {
      excludeSelf: true,
      selfUuid: "me",
      excludeIds: ["b"],
    }).map((p) => p.id);
    expect(ids).toEqual(["a"]);
  });

  it("不知道自己是谁时不误删", () => {
    expect(applyExclusion(parties, { excludeSelf: true, selfUuid: null })).toHaveLength(3);
  });
});

describe("filterParties", () => {
  const parties = [
    partyFromColleague({ ...BASE, department_name: "研发部" }),
    partyFromColleague({ ...BASE, user_uuid: "u-2", username: "lisi", real_name: "李四" }),
  ];

  it("匹配显示名、副标题与用户名，不区分大小写", () => {
    expect(filterParties(parties, "李").map((p) => p.id)).toEqual(["u-2"]);
    expect(filterParties(parties, "研发").map((p) => p.id)).toEqual(["u-1"]);
    expect(filterParties(parties, "LISI").map((p) => p.id)).toEqual(["u-2"]);
    expect(filterParties(parties, "  ")).toHaveLength(2);
  });
});

describe("moveActive / clampActive", () => {
  it("到头循环，空列表为 -1", () => {
    expect(moveActive(-1, 1, 3)).toBe(0);
    expect(moveActive(-1, -1, 3)).toBe(2);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(0, 1, 0)).toBe(-1);
  });

  it("列表变短时夹回范围", () => {
    expect(clampActive(5, 2)).toBe(1);
    expect(clampActive(-1, 2)).toBe(0);
    expect(clampActive(1, 0)).toBe(-1);
  });
});
