import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CORE_NODE_DEFS } from "./index";
import { PORT_CATALOG, port, type PortId, type PortMeta } from "./portCatalog";

const LOCALES_ROOT = resolve("src/i18n/locales");

const LOCALES = readdirSync(LOCALES_ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

function localeKeys(locale: string, namespace: string): Set<string> {
  const raw = readFileSync(resolve(LOCALES_ROOT, locale, `${namespace}.json`), "utf8");
  return new Set(Object.keys(JSON.parse(raw) as Record<string, string>));
}

describe("PORT_CATALOG", () => {
  it("round-trips every catalog id through port()", () => {
    for (const id of Object.keys(PORT_CATALOG) as PortId[]) {
      const definition = port(id);
      const meta: PortMeta = PORT_CATALOG[id];
      expect(definition.id).toBe(id);
      expect(definition.label).toBe(meta.labelKey);
      expect(definition.dataType).toBe(meta.dataType);
      expect(definition.required).toBe(meta.required ?? true);
      expect(definition.cardinality).toBe(meta.cardinality ?? "single");
      // `elementType` 只在容器口上存在，且容器口必须带上它（缺省补 any）。
      expect(definition.elementType, id).toBe(
        meta.dataType === "list" ? (meta.elementType ?? "any") : undefined,
      );
    }
  });

  it("keeps Task-only media generation nodes out of shared core defs", () => {
    const coreTypes = CORE_NODE_DEFS.map((definition) => definition.type);
    expect(coreTypes).toEqual([
      "start",
      "end",
      "text_input",
      "llm",
      "code",
      "http_request",
      "condition",
      "delay",
      "human_review",
    ]);
    for (const type of ["image_gen", "video_gen"]) {
      expect(coreTypes).not.toContain(type);
    }
  });

  /**
   * 每个端口必须有自己的 labelKey。曾出现 `summary` 借用 `port.text` 的情况，
   * 面板上两个语义不同的口显示同一个名字，而任何测试都不会变红。
   */
  it("gives every port its own labelKey", () => {
    const seen = new Map<string, PortId>();
    for (const id of Object.keys(PORT_CATALOG) as PortId[]) {
      const { labelKey } = PORT_CATALOG[id] as PortMeta;
      expect(labelKey, id).toMatch(/^port\./);
      expect(seen.get(labelKey), `${labelKey} shared by ${seen.get(labelKey)} and ${id}`).toBe(
        undefined,
      );
      seen.set(labelKey, id);
    }
  });

  it("resolves every catalog labelKey in the tasks namespace of every locale", () => {
    const labelKeys = (Object.keys(PORT_CATALOG) as PortId[]).map(
      (id) => (PORT_CATALOG[id] as PortMeta).labelKey,
    );
    expect(LOCALES.length).toBeGreaterThan(0);
    for (const locale of LOCALES) {
      const keys = localeKeys(locale, "tasks");
      const missing = labelKeys.filter((key) => !keys.has(key));
      expect(missing, `${locale}/tasks.json`).toEqual([]);
    }
  });
});
