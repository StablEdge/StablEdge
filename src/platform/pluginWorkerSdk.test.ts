import { describe, expect, it, vi } from "vitest";
import type { JsonValue } from "../../plugin/sdk/worker";
import { createMockWorker } from "../../plugin/sdk/worker/mock";

describe("Worker schedule host API", () => {
  it("allows a worker operation to upsert its declared trigger", async () => {
    const host = vi.fn(
      async (_method: string, params: JsonValue): Promise<JsonValue> => ({
        trigger_id: String((params as Record<string, JsonValue>).trigger_id),
        enabled: true,
        paused: false,
        interval_seconds: 1800,
        next_run_at: 2_000,
        failure_count: 0,
        backoff_until: null,
        last_error_code: null,
      }),
    );
    const worker = createMockWorker(
      {
        operations: {
          configure: async (_input, context) =>
            context.callHost("host.schedule.upsert", {
              trigger_id: "sync-docs",
              interval_seconds: 1800,
              cursor: { page: "next" },
            }),
        },
      },
      { host },
    );

    const result = await worker.invoke("configure", null);
    expect(host).toHaveBeenCalledWith(
      "host.schedule.upsert",
      expect.objectContaining({ trigger_id: "sync-docs", interval_seconds: 1800 }),
    );
    expect((result as Record<string, JsonValue>).enabled).toBe(true);
  });

  it("passes credential references without embedding the secret", async () => {
    const host = vi.fn(
      async (_method: string, _params: JsonValue): Promise<JsonValue> => ({
        status: 200,
        headers: {},
        body_type: "json",
        body: { ok: true },
      }),
    );
    const worker = createMockWorker(
      {
        operations: {
          sync: async (_input, context) =>
            context.callHost("host.net.fetch", {
              url: "https://open.example.com/data",
              method: "GET",
              credential_refs: ["access-token"],
            }),
        },
      },
      { host },
    );

    await worker.invoke("sync", null);
    expect(host).toHaveBeenCalledWith(
      "host.net.fetch",
      expect.objectContaining({ credential_refs: ["access-token"] }),
    );
    expect(JSON.stringify(host.mock.calls)).not.toContain("secret-value");
  });
});
