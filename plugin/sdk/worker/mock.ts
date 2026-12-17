import type { JsonValue, WorkerDefinition, WorkerHostMethod, WorkerIdentity } from "./index";

export interface MockProgressReport {
  value: number;
  message?: string;
}

export interface MockWorkerOptions {
  identity?: WorkerIdentity;
  host?: (method: WorkerHostMethod, params: JsonValue) => JsonValue | Promise<JsonValue>;
}

export function createMockWorker(definition: WorkerDefinition, options: MockWorkerOptions = {}) {
  const identity = options.identity ?? {
    plugin_id: "mock.plugin",
    plugin_version: "0.0.0",
    worker_id: "mock-worker",
  };
  /** 各次调用里 `context.progress` 的原始入参（不钳值、不截断，不断言宿主的处理）。 */
  const progressReports: MockProgressReport[] = [];
  return {
    progressReports,
    async health() {
      return (await definition.health?.()) ?? { status: "ready" as const };
    },
    async invoke(operation: string, input: JsonValue, signal = new AbortController().signal) {
      const handler = definition.operations[operation];
      if (!handler) throw new Error(`WORKER_METHOD_NOT_FOUND:${operation}`);
      return handler(input, {
        identity,
        signal,
        callHost: async <T extends JsonValue>(method: WorkerHostMethod, params: unknown) => {
          if (!options.host) throw new Error(`MOCK_HOST_METHOD_UNHANDLED:${method}`);
          return (await options.host(method, params as JsonValue)) as T;
        },
        progress: (value: number, message?: string) => {
          progressReports.push(message === undefined ? { value } : { value, message });
        },
      });
    },
  };
}
