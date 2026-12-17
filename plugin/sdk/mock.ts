import type {
  PluginFilesExportBlobOptions,
  PluginFilesExportBlobResult,
  PluginFilesOpenFileOptions,
  PluginFilesOpenFileResult,
  PluginCaptureOutput,
  PluginNetFetchOptions,
  PluginNetFetchResponse,
  PluginWorkspaceBlobPutOptions,
  PluginWorkspaceBlobRef,
  PluginWorkspaceContext,
  PluginWorkspaceContextSnapshot,
  PluginWorkspacePlacement,
  PluginWorkerInvokeOptions,
  PluginWorkerInvokeResult,
  PluginWorkerInvocation,
  PluginWorkerStatus,
  PluginWorkerTarget,
  StablEdgePluginApi,
} from "./workspace";
import { createMockAgentApi, type MockAgentLiteOptions } from "./mockAgentLite";
import { createMockChatApi, type MockChatOptions } from "./mockChat";
import { createMockEditorApi, type MockEditorOptions } from "./mockEditor";
import { createMockSurfaceApi, type MockSurfaceOptions } from "./mockSurface";
import { createMockWindowApi, type MockWindowOptions } from "./mockWindow";

export { emitMockSurfaceMessage } from "./mockSurface";

export interface MockPluginOptions
  extends MockWindowOptions,
    MockSurfaceOptions,
    MockEditorOptions,
    MockAgentLiteOptions,
    MockChatOptions {
  context?: Partial<PluginWorkspaceContext>;
  onContextPublish?: (snapshot: PluginWorkspaceContextSnapshot) => Promise<void> | void;
  onBlobPut?: (
    source: Blob,
    options: PluginWorkspaceBlobPutOptions,
  ) => Promise<PluginWorkspaceBlobRef | void> | PluginWorkspaceBlobRef | void;
  onBlobDelete?: (blobId: string) => Promise<void> | void;
  onFilesExportBlob?: (
    blob: PluginWorkspaceBlobRef,
    options: PluginFilesExportBlobOptions,
  ) => Promise<PluginFilesExportBlobResult> | PluginFilesExportBlobResult;
  onFilesOpenFile?: (
    options: PluginFilesOpenFileOptions,
  ) => Promise<PluginFilesOpenFileResult> | PluginFilesOpenFileResult;
  onNetFetch?: (
    url: string,
    options: PluginNetFetchOptions,
  ) => Promise<PluginNetFetchResponse> | PluginNetFetchResponse;
  onServiceInvoke?: (
    serviceId: string,
    method: string,
    params: Record<string, unknown>,
  ) => Promise<unknown> | unknown;
  onWorkerInvoke?: (
    target: PluginWorkerTarget,
    operation: string,
    input: unknown,
    options: PluginWorkerInvokeOptions,
  ) => Promise<unknown> | unknown;
}

export function installMockPlugin(options: MockPluginOptions = {}): StablEdgePluginApi {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const values = new Map<string, unknown>();
  const blobs = new Map<string, { ref: PluginWorkspaceBlobRef; source: Blob }>();
  let placement: PluginWorkspacePlacement = options.context?.placement ?? "replace_editor";
  let contextVersion = 0;
  let blobSequence = 0;
  let workerSequence = 0;
  const workerRequests = new Map<string, PluginWorkerStatus>();
  const invokeWorker = async (
    requestId: string,
    target: PluginWorkerTarget,
    operation: string,
    input: unknown,
    invokeOptions: PluginWorkerInvokeOptions,
  ) => {
    workerRequests.set(requestId, { request_id: requestId, state: "running" });
    try {
      const output = await options.onWorkerInvoke?.(
        structuredClone(target),
        operation,
        structuredClone(input),
        structuredClone(invokeOptions),
      );
      const result = { request_id: requestId, output };
      workerRequests.set(requestId, { ...result, state: "succeeded" });
      return result;
    } catch (error) {
      workerRequests.set(requestId, {
        request_id: requestId,
        state: "failed",
        error: {
          code: "MOCK_WORKER_ERROR",
          message: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  };
  const i18nState = {
    locale: options.context?.locale ?? navigator.language,
    messages: options.context?.messages ?? {},
  };
  const captureProviders = new Map<
    string,
    () => Promise<Blob | PluginCaptureOutput> | Blob | PluginCaptureOutput
  >();
  const api: StablEdgePluginApi = {
    ready: async () => ({
      plugin_id: options.context?.plugin_id ?? "dev.mock",
      workspace_id: options.context?.workspace_id ?? "main",
      instance_id: options.context?.instance_id ?? "browser-mock",
      placement,
      granted_permissions: [...(options.context?.granted_permissions ?? [])],
      theme: options.context?.theme ?? "light",
      locale: i18nState.locale,
      messages: { ...i18nState.messages },
      user: options.context?.user ? { ...options.context.user } : undefined,
    }),
    i18n: {
      get locale() {
        return i18nState.locale;
      },
      t: (key, fallback) => i18nState.messages[key] ?? fallback ?? key,
      messages: () => ({ ...i18nState.messages }),
      onChange: (listener) => {
        const wrapped = (payload: unknown) => {
          const snapshot = payload as Partial<{
            locale: string;
            messages: Record<string, string>;
          }> | null;
          if (snapshot?.locale) i18nState.locale = snapshot.locale;
          if (snapshot?.messages) i18nState.messages = snapshot.messages;
          listener({ locale: i18nState.locale, messages: { ...i18nState.messages } });
        };
        return api.events.on("host.locale_changed", wrapped);
      },
    },
    context: {
      publish: async (snapshot) => {
        await options.onContextPublish?.(structuredClone(snapshot));
        contextVersion += 1;
        return { version: contextVersion };
      },
    },
    ...createMockAgentApi(options, (name, payload) => api.events.emit(name, payload)),
    events: {
      on: (name, listener) => {
        const set = listeners.get(name) ?? new Set();
        set.add(listener);
        listeners.set(name, set);
        return () => set.delete(listener);
      },
      emit: async (name, payload) => {
        for (const listener of listeners.get(name) ?? []) listener(payload);
        return null;
      },
    },
    storage: {
      get: async <T>(key: string) => (values.get(key) as T | undefined) ?? null,
      set: async (key, value) => {
        values.set(key, structuredClone(value));
        return null;
      },
      delete: async (key) => {
        values.delete(key);
        return null;
      },
      getUsage: async () => ({
        kv_used_bytes: [...values.values()].reduce<number>(
          (total, value) => total + new TextEncoder().encode(JSON.stringify(value)).byteLength,
          0,
        ),
        kv_total_limit_bytes: 1024 * 1024,
        kv_item_limit_bytes: 64 * 1024,
        blob_used_bytes: [...blobs.values()].reduce(
          (total, value) => total + value.ref.size_bytes,
          0,
        ),
        blob_total_limit_bytes: 512 * 1024 * 1024,
        blob_item_limit_bytes: 64 * 1024 * 1024,
      }),
      blob: {
        put: async (source, putOptions = {}) => {
          const overridden = await options.onBlobPut?.(source, structuredClone(putOptions));
          const blobId = (++blobSequence).toString(16).padStart(32, "0");
          const blobRef: PluginWorkspaceBlobRef = overridden ?? {
            blob_id: blobId,
            src: `/secure/plugin-ui/${"0".repeat(32)}/__blob/${blobId}`,
            media_type: putOptions.media_type || source.type || "application/octet-stream",
            size_bytes: source.size,
            filename: putOptions.filename ?? null,
            created_at: Date.now(),
          };
          blobs.set(blobRef.blob_id, { ref: structuredClone(blobRef), source });
          return structuredClone(blobRef);
        },
        delete: async (blobId) => {
          await options.onBlobDelete?.(blobId);
          blobs.delete(blobId);
          return null;
        },
        list: async () => [...blobs.values()].map(({ ref }) => structuredClone(ref)),
        resolve: async (blobId) => {
          const stored = blobs.get(blobId);
          if (!stored) throw new Error(`Unknown mock blob: ${blobId}`);
          return structuredClone(stored.ref);
        },
      },
    },
    files: {
      exportBlob: async (blob, exportOptions = {}) => {
        const blobId = typeof blob === "string" ? blob : blob.blob_id;
        const stored = blobs.get(blobId);
        if (!stored) throw new Error(`Unknown mock blob: ${blobId}`);
        return (
          (await options.onFilesExportBlob?.(
            structuredClone(stored.ref),
            structuredClone(exportOptions),
          )) ?? { cancelled: false, bytes_written: stored.ref.size_bytes }
        );
      },
      openFile: async (openOptions) =>
        (await options.onFilesOpenFile?.(structuredClone(openOptions))) ?? { cancelled: true },
    },
    worker: {
      invoke: <T = unknown>(
        target: PluginWorkerTarget,
        operation: string,
        input?: unknown,
        invokeOptions: PluginWorkerInvokeOptions = {},
      ): Promise<PluginWorkerInvokeResult<T>> => {
        const requestId = `mock-worker-${++workerSequence}`;
        return invokeWorker(requestId, target, operation, input, invokeOptions) as Promise<
          PluginWorkerInvokeResult<T>
        >;
      },
      invokeCancelable: <T = unknown>(
        target: PluginWorkerTarget,
        operation: string,
        input?: unknown,
        invokeOptions: PluginWorkerInvokeOptions = {},
      ): PluginWorkerInvocation<T> => {
        const requestId = `mock-worker-${++workerSequence}`;
        return {
          request_id: requestId,
          result: invokeWorker(requestId, target, operation, input, invokeOptions) as Promise<
            PluginWorkerInvokeResult<T>
          >,
        };
      },
      status: async <T = unknown>(requestId: string): Promise<PluginWorkerStatus<T>> => {
        const status = workerRequests.get(requestId);
        if (!status) throw new Error(`Unknown mock worker request: ${requestId}`);
        return structuredClone(status) as PluginWorkerStatus<T>;
      },
      cancel: async (requestId) => {
        const status = workerRequests.get(requestId);
        if (!status) throw new Error(`Unknown mock worker request: ${requestId}`);
        const cancelled = status.state === "queued" || status.state === "running";
        if (cancelled) {
          workerRequests.set(requestId, { request_id: requestId, state: "cancelled" });
        }
        return { request_id: requestId, cancelled };
      },
    },
    services: {
      invoke: async <T = unknown>(
        serviceId: string,
        method: string,
        params: Record<string, unknown> = {},
      ) => (await options.onServiceInvoke?.(serviceId, method, structuredClone(params))) as T,
    },
    net: {
      fetch: async (url, fetchOptions = {}) =>
        (await options.onNetFetch?.(url, structuredClone(fetchOptions))) ?? {
          status: 200,
          headers: { "content-type": "text/plain" },
          body_type: "text",
          body: "",
        },
    },
    ui: {
      setTitle: async () => null,
      setDirty: async () => null,
      requestPlacement: async (next) => {
        placement = next;
        return null;
      },
      openExternal: async () => null,
      capture: {
        register: (providerId, provider) => {
          captureProviders.set(providerId, provider);
          return () => captureProviders.delete(providerId);
        },
        capture: async (providerId) => {
          const provider = captureProviders.get(providerId);
          if (!provider) throw new Error(`Capture provider not registered: ${providerId}`);
          const output = await provider();
          const blob = output instanceof Blob ? output : output.blob;
          return {
            ref: await api.storage.blob.put(blob, {
              filename: `${providerId}.png`,
              media_type: "image/png",
            }),
            width: output instanceof Blob ? 1 : output.width,
            height: output instanceof Blob ? 1 : output.height,
          };
        },
      },
      close: async () => null,
    },
  };
  Object.assign(api, createMockWindowApi(options, api.events.emit, api.events.on));
  Object.assign(api, createMockSurfaceApi(options, api.events.emit, api.events.on));
  Object.assign(api, createMockEditorApi(options));
  Object.assign(api, createMockChatApi(options));
  Object.defineProperty(window, "stabledgePlugin", { value: api, configurable: true });
  return api;
}
