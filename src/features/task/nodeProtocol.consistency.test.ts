import { describe, expect, it } from "vitest";
import registry from "../../../protocol/node-v1/registry.json";
import { TASK_NODE_DEFS } from "./nodeRegistry";

describe("node-v1 Host registry", () => {
  it("covers the complete Task NodeSpec closed set", () => {
    const hostTaskTypes = registry.nodes
      .filter((node) => node.containers.includes("task"))
      .map((node) => node.type)
      .sort();
    const frontendTaskTypes = TASK_NODE_DEFS.map((node) => node.type).sort();

    expect(hostTaskTypes).toEqual(frontendTaskTypes);
  });

  it("does not admit plugin-contributed node identities", () => {
    expect(registry.nodes.every((node) => !node.type.startsWith("plugin:"))).toBe(true);
  });
});
