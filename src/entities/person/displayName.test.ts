import { describe, expect, it } from "vitest";
import { fromWireNames, namesMatch, personDisplayName, personSearchNames } from "./displayName";

describe("personDisplayName", () => {
  it("真名优先于昵称和用户名", () => {
    expect(personDisplayName({ realName: "张三", nickname: "小张", username: "zhangsan" })).toBe(
      "张三",
    );
  });

  it("真名为空或只有空白时取昵称", () => {
    expect(personDisplayName({ realName: "  ", nickname: " 小张 ", username: "zhangsan" })).toBe(
      "小张",
    );
  });

  it("个人账号没有昵称时回退到用户名", () => {
    expect(personDisplayName({ realName: "", nickname: null, username: "zhangsan" })).toBe(
      "zhangsan",
    );
  });

  it("三种名字都没有时返回空串", () => {
    expect(personDisplayName({})).toBe("");
  });
});

describe("personSearchNames / namesMatch", () => {
  const names = personSearchNames({ realName: "张三", nickname: "Ann", username: "zhangsan" });

  it("去空串、去重", () => {
    expect(personSearchNames({ realName: "bob", nickname: " ", username: "bob" })).toEqual(["bob"]);
  });

  it("三种名字任意一个都能搜到，不分大小写", () => {
    expect(namesMatch(names, "张")).toBe(true);
    expect(namesMatch(names, "ann")).toBe(true);
    expect(namesMatch(names, "ZHANG")).toBe(true);
    expect(namesMatch(names, "李")).toBe(false);
  });

  it("关键词为空时一律命中", () => {
    expect(namesMatch(names, "  ")).toBe(true);
  });

  it("UB 下划线字段可直接转换", () => {
    expect(
      personDisplayName(fromWireNames({ real_name: "", nickname: "小李", username: "li" })),
    ).toBe("小李");
  });
});
