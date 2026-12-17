import { describe, expect, it } from "vitest";
import type { DataType } from "../../../../types/workflow";
import {
  DATA_TYPES,
  isAssignable,
  isDataType,
  isReferenceable,
  normalizeEdgeDataType,
  parseDataType,
  parsePortDefinition,
} from "./dataType";

/**
 * 可赋值矩阵，**手写而非由规则推导**——若这里改成复算一遍 `isAssignable` 的逻辑，
 * 同一个错误会在实现和断言里同时出现，测试就废了。每行是"该源类型允许连到的全部目标"，
 * 表外的 121 - N 个组合一律必须拒绝。
 *
 * `list` 行按默认 `elementType: any` 算，元素类型的细则另见下面的 list 专项。
 */
const ALLOWED: Record<DataType, readonly DataType[]> = {
  text: ["text", "any"],
  number: ["number", "any"],
  boolean: ["boolean", "any"],
  // object → text 是唯一的隐式转换：llm / template 本来就对入参做字符串化。
  object: ["object", "text", "any"],
  image: ["image", "file", "any"],
  video: ["video", "file", "any"],
  audio: ["audio", "file", "any"],
  // 反向不行：不能假定一个通用文件是图片。
  file: ["file", "any"],
  list: ["list", "any"],
  any: [...DATA_TYPES],
  trigger: ["trigger", "any"],
};

describe("isAssignable", () => {
  it("accepts exactly the pairs in the matrix and rejects every other one", () => {
    for (const source of DATA_TYPES) {
      for (const target of DATA_TYPES) {
        const expected = ALLOWED[source].includes(target);
        expect(
          isAssignable({ dataType: source }, { dataType: target }),
          `${source} → ${target}`,
        ).toBe(expected);
      }
    }
  });

  /**
   * 回归护栏：`any` 的全放行一旦被挪到 `trigger` 判定之后，`start`（只输出 trigger）
   * 就连不到 `code` / `end` / `delay`（输入口都是 any），几乎每张图的第一条边都会变红。
   */
  it("keeps the any escape hatch ahead of the trigger rule in both directions", () => {
    expect(isAssignable({ dataType: "trigger" }, { dataType: "any" })).toBe(true);
    expect(isAssignable({ dataType: "any" }, { dataType: "trigger" })).toBe(true);
  });

  it("isolates trigger from every concrete data type", () => {
    for (const type of DATA_TYPES) {
      if (type === "trigger" || type === "any") continue;
      expect(isAssignable({ dataType: type }, { dataType: "trigger" }), type).toBe(false);
      expect(isAssignable({ dataType: "trigger" }, { dataType: type }), type).toBe(false);
    }
  });

  it("compares list element types, reusing the scalar rules", () => {
    const list = (elementType: Exclude<DataType, "list">) =>
      ({ dataType: "list", elementType }) as const;

    expect(isAssignable(list("text"), list("text"))).toBe(true);
    expect(isAssignable(list("text"), list("number"))).toBe(false);
    // 元素侧的 any 同样是逃逸口，这是 asset_list 机械映射为 list<any> 后行为不变的依据。
    expect(isAssignable(list("any"), list("text"))).toBe(true);
    expect(isAssignable(list("text"), list("any"))).toBe(true);
    // 媒体 → file 的协变在元素层同样成立。
    expect(isAssignable(list("image"), list("file"))).toBe(true);
    expect(isAssignable(list("file"), list("image"))).toBe(false);
    // 缺省 elementType 视为 any。
    expect(isAssignable({ dataType: "list" }, list("video"))).toBe(true);
  });

  it("never mixes a container with its element type", () => {
    expect(isAssignable({ dataType: "text" }, { dataType: "list", elementType: "text" })).toBe(
      false,
    );
    expect(isAssignable({ dataType: "list", elementType: "text" }, { dataType: "text" })).toBe(
      false,
    );
  });
});

describe("parseDataType", () => {
  it("normalizes the two retired literals", () => {
    expect(parseDataType("structured")).toEqual({ dataType: "object" });
    expect(parseDataType("asset_list")).toEqual({ dataType: "list", elementType: "any" });
  });

  it("defaults a bare list to list<any>", () => {
    expect(parseDataType("list")).toEqual({ dataType: "list", elementType: "any" });
  });

  it("returns null for anything it cannot recognize", () => {
    for (const raw of ["", "array[text]", "String", "branch", null, 42, {}]) {
      expect(parseDataType(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it("accepts every writable type", () => {
    for (const type of DATA_TYPES) {
      expect(parseDataType(type)?.dataType, type).toBe(type);
    }
  });
});

describe("normalizeEdgeDataType", () => {
  /**
   * 存量视频图把整张 React Flow 图 JSON.stringify 落盘，边上带着旧字面量。
   * 认不出的值必须兜 `any`——让一张老图因为一个陌生字符串打不开是不可接受的。
   */
  it("falls back to any instead of failing on unknown input", () => {
    expect(normalizeEdgeDataType("structured")).toBe("object");
    expect(normalizeEdgeDataType("asset_list")).toBe("list");
    expect(normalizeEdgeDataType("text")).toBe("text");
    expect(normalizeEdgeDataType("who_knows")).toBe("any");
    expect(normalizeEdgeDataType(undefined)).toBe("any");
    expect(normalizeEdgeDataType(null)).toBe("any");
  });
});

describe("parsePortDefinition", () => {
  const base = { id: "images", label: "port.images" };

  it("fills defaults for cardinality and required", () => {
    expect(parsePortDefinition({ ...base, dataType: "text" })).toEqual({
      id: "images",
      label: "port.images",
      dataType: "text",
      cardinality: "single",
      required: true,
    });
  });

  it("keeps elementType only on list ports", () => {
    expect(parsePortDefinition({ ...base, dataType: "list", elementType: "image" })).toEqual({
      id: "images",
      label: "port.images",
      dataType: "list",
      elementType: "image",
      cardinality: "single",
      required: true,
    });
    expect(parsePortDefinition({ ...base, dataType: "text", elementType: "image" })).toBeNull();
  });

  it("rejects nested containers", () => {
    expect(parsePortDefinition({ ...base, dataType: "list", elementType: "list" })).toBeNull();
  });

  it("rejects structurally invalid input", () => {
    expect(parsePortDefinition(null)).toBeNull();
    expect(parsePortDefinition({ label: "x", dataType: "text" })).toBeNull();
    expect(parsePortDefinition({ ...base, dataType: "nope" })).toBeNull();
    expect(parsePortDefinition({ ...base, dataType: "text", cardinality: "many" })).toBeNull();
    expect(parsePortDefinition({ ...base, dataType: "text", required: "yes" })).toBeNull();
  });

  it("accepts the retired literals so old node data still loads", () => {
    expect(parsePortDefinition({ ...base, dataType: "asset_list" })).toMatchObject({
      dataType: "list",
      elementType: "any",
    });
  });
});

describe("isReferenceable", () => {
  const allow = (...types: DataType[]) => types.map((dataType) => ({ dataType }));

  /**
   * 变量引用的落点是字符串模板，标量一律会被 stringify，所以这里比数据边宽一档。
   * 回归背景：过滤器原先按类型字面量相等匹配，F1 把 `status_code` 从 `structured` 重标为
   * `number` 后，它就从 HTTP body 的候选里消失了。
   */
  it("offers stringifiable scalars to a text-only field", () => {
    expect(isReferenceable({ dataType: "number" }, allow("text"))).toBe(true);
    expect(isReferenceable({ dataType: "boolean" }, allow("text"))).toBe(true);
  });

  it("does not leak that leniency back into data edges", () => {
    expect(isAssignable({ dataType: "number" }, { dataType: "text" })).toBe(false);
  });

  /** 相等匹配把 `any` 口（`code.output` / `condition.true`）从每个带类型限制的框里漏掉了。 */
  it("offers any-typed ports to every typed field", () => {
    expect(isReferenceable({ dataType: "any" }, allow("text"))).toBe(true);
    expect(isReferenceable({ dataType: "any" }, allow("image"))).toBe(true);
  });

  it("keeps media and containers out of text fields", () => {
    expect(isReferenceable({ dataType: "image" }, allow("text"))).toBe(false);
    expect(isReferenceable({ dataType: "list", elementType: "text" }, allow("text"))).toBe(false);
  });

  it("still honours object → text and media → file", () => {
    expect(isReferenceable({ dataType: "object" }, allow("text"))).toBe(true);
    expect(isReferenceable({ dataType: "image" }, allow("file"))).toBe(true);
  });

  it("accepts a source matching any one of several allowed types", () => {
    expect(isReferenceable({ dataType: "object" }, allow("text", "object"))).toBe(true);
    expect(isReferenceable({ dataType: "video" }, allow("text", "object"))).toBe(false);
  });
});

describe("isDataType", () => {
  it("rejects the retired literals as writable values", () => {
    expect(isDataType("structured")).toBe(false);
    expect(isDataType("asset_list")).toBe(false);
    expect(isDataType("object")).toBe(true);
  });
});
