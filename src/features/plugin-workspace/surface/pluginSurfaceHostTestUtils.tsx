/**
 * `PluginSurfaceHost` 组件测试的共用夹具：插件与实例常量、挂载、假 iframe、发请求与等应答。
 * 各测试文件自己 `vi.mock` 主题 store，并在 `beforeEach` 里调用 {@link resetRequestSequence}。
 */
import { waitFor } from "@testing-library/react";
import { act } from "react";

import { PLUGIN_SURFACE_KIND, type PluginSurfaceHostKind } from "./pluginSurfaceConstants";
import { PluginSurfaceHost } from "./PluginSurfaceHost";
import type { PluginSurfaceRequestHandler } from "./pluginSurfaceTypes";

export const PLUGIN = "com.example.multi";
export const VERSION = "1.0";

export interface Instance {
  id: string;
  nonce: string;
  kind?: PluginSurfaceHostKind;
}

export const A: Instance = { id: "instance-a", nonce: "nonce-a" };
export const B: Instance = { id: "instance-b", nonce: "nonce-b" };

function urlFor(id: string) {
  return `http://127.0.0.1:17641/secure/plugin-ui/token-${id}/index.html`;
}

export function host(instance: Instance, handler: PluginSurfaceRequestHandler, extra = {}) {
  return (
    <PluginSurfaceHost
      key={instance.id}
      pluginId={PLUGIN}
      workspaceId="main"
      instanceId={instance.id}
      surfaceKind={instance.kind ?? PLUGIN_SURFACE_KIND.WORKSPACE}
      nonce={instance.nonce}
      url={urlFor(instance.id)}
      bridgeVersion={VERSION}
      title={instance.id}
      handler={handler}
      {...extra}
    />
  );
}

/** 给某个实例的 iframe 装上假 contentWindow，返回它收到的报文。 */
export function attachFrame(container: HTMLElement, instanceId: string) {
  const frame = container.querySelector<HTMLIFrameElement>(
    `iframe[data-plugin-surface-instance="${instanceId}"]`,
  );
  if (!frame) throw new Error(`iframe ${instanceId} is not mounted`);
  const posted: Array<Record<string, unknown>> = [];
  const contentWindow = { postMessage: (message: Record<string, unknown>) => posted.push(message) };
  Object.defineProperty(frame, "contentWindow", { configurable: true, get: () => contentWindow });
  return { frame, posted, contentWindow };
}

let sequence = 0;

/** 每条用例开始前把请求序号清零，`request_id` 与拆分前单文件时一致。 */
export function resetRequestSequence() {
  sequence = 0;
}

export async function send(
  source: object,
  instance: Instance,
  method: string,
  params: Record<string, unknown> = {},
  overrides: Record<string, unknown> = {},
) {
  sequence += 1;
  const requestId = `request-${sequence}-${method}`;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: source as MessageEventSource,
        data: {
          protocol_version: VERSION,
          instance_id: instance.id,
          nonce: instance.nonce,
          request_id: requestId,
          method,
          params,
          ...overrides,
        },
      }),
    );
  });
  return requestId;
}

export async function replyTo(posted: Array<Record<string, unknown>>, requestId: string) {
  return waitFor(() => {
    const reply = posted.find((message) => message.request_id === requestId);
    if (!reply) throw new Error(`no reply for ${requestId}`);
    return reply as { ok: boolean; result?: unknown; error?: { code: string } };
  });
}

export const echoHandler: PluginSurfaceRequestHandler = async ({ envelope, context }) => ({
  instance: context.instanceId,
  method: envelope.method,
});
