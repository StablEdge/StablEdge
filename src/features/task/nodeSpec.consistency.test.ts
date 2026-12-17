import { describe, expect, it } from "vitest";
import {
  buildNodeDefaultConfig,
  getBuilderWritableKeys,
  runnerConfigToWire,
  wireConfigToRunner,
} from "../flow/nodes/defs/nodeSpec";
import { PORT_CATALOG, type PortId } from "../flow/nodes/defs/portCatalog";
import { taskNodeBuilderWritableKeys } from "./builder/graphOpApplier";
import { nodeSchemas } from "./builder/taskBuilderRequest";
import { TASK_NODE_DEFS, TASK_NODE_IO, TASK_PALETTE_GROUPS } from "./nodeRegistry";
import { TASK_NODE_EXECUTORS } from "./runners";

describe("task NodeSpec consistency gate", () => {
  it("declares persistence and a deterministic wire key for every field", () => {
    for (const spec of TASK_NODE_DEFS) {
      const wireKeys = new Set<string>();
      for (const [key, field] of Object.entries(spec.configFields)) {
        if (field.persist === false) continue;
        const wireKey = field.wireKey ?? key;
        expect(wireKey, `${spec.type}.${key}`).not.toBe("");
        expect(wireKeys.has(wireKey), `${spec.type}.${wireKey} duplicated`).toBe(false);
        wireKeys.add(wireKey);
      }
    }
  });

  it("round-trips every default config without field loss", () => {
    for (const spec of TASK_NODE_DEFS) {
      const defaults = buildNodeDefaultConfig(spec);
      const wire = runnerConfigToWire(spec, defaults);
      const back = wireConfigToRunner(spec, wire);
      expect(back, spec.type).toEqual(defaults);
      for (const [key, field] of Object.entries(spec.configFields)) {
        const wireKey = field.wireKey ?? key;
        expect(wireKey in wire, `${spec.type}.${key} draft leaked`).toBe(field.persist !== false);
      }
    }
  });

  it("derives Builder schemas and config whitelist from the same specs", () => {
    const schemas = nodeSchemas();
    expect(schemas).toHaveLength(TASK_NODE_DEFS.length);
    for (const spec of TASK_NODE_DEFS) {
      const schema = schemas.find((candidate) => candidate.type === spec.type);
      const writable = getBuilderWritableKeys(spec);
      expect(Object.keys(spec.configSchema)).toEqual(Object.keys(spec.configFields));
      expect(schema?.builderWritableKeys).toEqual(writable);
      expect(taskNodeBuilderWritableKeys(spec.type)).toEqual(writable);
      expect(schema?.configFields).toEqual(
        Object.fromEntries(
          Object.entries(spec.configFields).map(([key, field]) => [
            key,
            {
              kind: field.kind,
              wireKey: field.wireKey ?? key,
              persist: field.persist !== false,
              builderWritable: field.builderWritable !== false,
              default: field.default,
              ...(field.options ? { enum: field.options } : {}),
            },
          ]),
        ),
      );
      expect(schema?.inputs).toEqual(
        spec.inputs.map(({ id, dataType, required, cardinality }) => ({
          id,
          dataType,
          required,
          cardinality,
        })),
      );
      expect(schema?.outputs).toEqual(
        spec.outputs.map(({ id, dataType, required, cardinality }) => ({
          id,
          dataType,
          required,
          cardinality,
        })),
      );
    }
  });

  it("exposes TASK_NODE_IO that matches every spec's static ports", () => {
    for (const spec of TASK_NODE_DEFS) {
      expect(TASK_NODE_IO[spec.type].inputs).toEqual(spec.inputs.map((item) => item.id));
      expect(TASK_NODE_IO[spec.type].outputs).toEqual(spec.outputs.map((item) => item.id));
    }
  });

  it("declares every static port id in PORT_CATALOG", () => {
    for (const spec of TASK_NODE_DEFS) {
      const io = TASK_NODE_IO[spec.type];
      for (const id of [...io.inputs, ...io.outputs]) {
        expect(PORT_CATALOG[id as PortId], `${spec.type}.${id}`).toBeDefined();
      }
    }
  });

  it("registers a runner for every closed-set type and nothing else", () => {
    expect(Object.keys(TASK_NODE_EXECUTORS).sort()).toEqual(
      TASK_NODE_DEFS.map((definition) => definition.type).sort(),
    );
  });

  it("0.4.0 隐藏尚未完成的图片与视频生成卡片", () => {
    const visibleTypes = TASK_PALETTE_GROUPS.flatMap((group) => group.types);
    expect(visibleTypes).not.toContain("image_gen");
    expect(visibleTypes).not.toContain("video_gen");
    // 仍保留 wire/runtime 兼容，已有任务不会因升级后反序列化失败。
    expect(TASK_NODE_DEFS.map((definition) => definition.type)).toEqual(
      expect.arrayContaining(["image_gen", "video_gen"]),
    );
  });
});
