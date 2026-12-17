import { describe, expect, it } from "vitest";
import { resolveWorkerPolicy } from "./workerPolicy";

type ManifestWorkers = Parameters<typeof resolveWorkerPolicy>[0];

function workers(declared: Array<Record<string, unknown>>): ManifestWorkers {
  return { workers: declared } as unknown as ManifestWorkers;
}

describe("resolveWorkerPolicy", () => {
  it("requests unrestricted for a worker declaring dev_unrestricted isolation", () => {
    const manifest = workers([
      { id: "local", isolation: "dev_unrestricted", execution_policy: "sandbox" },
    ]);
    expect(resolveWorkerPolicy(manifest, "local")).toBe("unrestricted");
  });

  it("requests trusted for a sandboxed worker declaring trusted execution", () => {
    const manifest = workers([
      { id: "metrics", isolation: "sandboxed_plugin", execution_policy: "trusted" },
    ]);
    expect(resolveWorkerPolicy(manifest, "metrics")).toBe("trusted");
  });

  it("falls back to sandbox for undeclared, missing or plain workers", () => {
    const manifest = workers([{ id: "plain", isolation: "sandboxed_plugin" }]);
    expect(resolveWorkerPolicy(manifest, "plain")).toBe("sandbox");
    expect(resolveWorkerPolicy(manifest, "unknown")).toBe("sandbox");
    expect(resolveWorkerPolicy(manifest, null)).toBe("sandbox");
  });
});
