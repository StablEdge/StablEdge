import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
  PLUGIN_WORKSPACE_PROTOCOL_VERSION,
} from "../../generated/pluginWorkspaceProtocol";
import type { PluginTopbarSurfaceSession } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { closePluginWorkspace } from "../../platform/pluginWorkspace";
import { invokePluginWorker } from "../../platform/pluginWorkers";
import { readPluginHostIdentity } from "../../platform/pluginIdentity";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import { invokePluginHostServiceFromBridge } from "../plugin-workspace/pluginHostServiceBridge";
import {
  clientRequestId,
  workerInvokeResult,
  workerTimeoutMs,
} from "../plugin-workspace/pluginWorkerBridge";
import {
  PLUGIN_SURFACE_KIND,
  pluginSurfaceTheme,
} from "../plugin-workspace/surface/pluginSurfaceConstants";
import { PluginSurfaceHost } from "../plugin-workspace/surface/PluginSurfaceHost";
import type { PluginSurfaceRequestHandler } from "../plugin-workspace/surface/pluginSurfaceTypes";
import { loadPluginMessages } from "../plugin-workspace/pluginWorkspaceLabels";
import type { PluginTopbarItemDefinition } from "./pluginTopbarModel";

const PERMISSION_DENIED = PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED;

/** 顶栏 surface 只开放 ready / host service / 自己声明的 Worker；其余方法一律拒绝。 */
function createTopbarBridgeHandler(
  item: PluginTopbarItemDefinition,
  isDark: () => boolean,
  appLocale: () => string,
): PluginSurfaceRequestHandler {
  return async ({ envelope, context }) => {
    switch (envelope.method) {
      case PLUGIN_WORKSPACE_METHOD.BRIDGE_READY:
        // 与 Workspace 面板同一套解析：插件声明的语言 + 应用当前语言，读失败退回空词表。
        return {
          theme: pluginSurfaceTheme(isDark()),
          ...(await loadPluginMessages({ pluginId: item.pluginId, i18n: item.i18n }, appLocale())),
          granted_permissions: item.capabilities,
          user: await readPluginHostIdentity(),
        };
      case PLUGIN_WORKSPACE_METHOD.HOST_SERVICE_INVOKE:
        return invokePluginHostServiceFromBridge(item.pluginId, envelope.params);
      case PLUGIN_WORKSPACE_METHOD.WORKER_INVOKE: {
        const workerId = requiredString(envelope.params.worker_id, "worker_id");
        if (workerId !== item.contribution.worker) {
          throw bridgeError(PERMISSION_DENIED, "worker is not declared by the active plugin");
        }
        const result = await invokePluginWorker({
          client_request_id: clientRequestId(envelope.params),
          caller: {
            plugin_id: item.pluginId,
            plugin_version: item.pluginVersion,
            worker_id: workerId,
            worker_instance_id: context.instanceId,
            workspace_id: item.contribution.id,
            workspace_instance_id: context.instanceId,
            snapshot_version: null,
            skill_name: null,
            thread_id: null,
            stream_id: null,
          },
          service_id: null,
          method: requiredString(envelope.params.operation, "operation"),
          params_json: JSON.stringify(envelope.params.input ?? null),
          policy: item.workerPolicy,
          timeout_ms: workerTimeoutMs(envelope.params),
        });
        return workerInvokeResult(result);
      }
      default:
        throw bridgeError(PERMISSION_DENIED, "method is unavailable in a topbar surface");
    }
  };
}

/**
 * 顶栏常驻 surface：会话跟着组件挂载走，不跟着窗口焦点走。
 *
 * 计时、性能监控这类工具一点到窗外就会 `blur`；若此时拆掉 iframe，页面态与计时器全断，
 * 只剩清单 label——那等于顶栏工具没法用。节能该由插件自己听可见性降频，而不是宿主拆会话。
 * iframe、bridge 校验与主题推送复用 {@link PluginSurfaceHost}（surfaceKind = topbar）。
 */
export function PluginTopbarSurface({ item }: { item: PluginTopbarItemDefinition }) {
  const [session, setSession] = useState<PluginTopbarSurfaceSession | null>(null);
  const isDark = useThemeStore(selectIsDark);
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const { i18n } = useTranslation();
  const appLocaleRef = useRef(i18n.language);
  appLocaleRef.current = i18n.language;

  useEffect(() => {
    let alive = true;
    let opened: PluginTopbarSurfaceSession | null = null;
    setSession(null);
    void invokeCmd(CMD.PLUGIN_TOPBAR_SURFACE_OPEN, {
      request: { plugin_id: item.pluginId, item_id: item.contribution.id },
    })
      .then((next) => {
        opened = next;
        if (alive) setSession(next);
        else void closePluginWorkspace(next.instance_id);
      })
      .catch(() => {
        // 清单 label 是安全兜底；换插件或重挂后会再试。
      });
    return () => {
      alive = false;
      if (opened) void closePluginWorkspace(opened.instance_id);
    };
  }, [item.contribution.id, item.pluginId]);

  const handler = useMemo(
    () =>
      createTopbarBridgeHandler(
        item,
        () => isDarkRef.current,
        () => appLocaleRef.current,
      ),
    [item],
  );

  if (!session) {
    return (
      <span
        className="h-7 truncate px-1.5 text-caption text-fg-muted"
        style={{ width: item.contribution.min_width }}
      >
        {item.contribution.label}
      </span>
    );
  }
  return (
    <div
      data-window-control="true"
      className="flex h-7 min-w-0 shrink"
      style={{
        minWidth: item.contribution.min_width,
        width: item.contribution.max_width,
        maxWidth: item.contribution.max_width,
      }}
    >
      <PluginSurfaceHost
        key={session.instance_id}
        pluginId={item.pluginId}
        workspaceId={item.contribution.id}
        instanceId={session.instance_id}
        surfaceKind={PLUGIN_SURFACE_KIND.TOPBAR}
        nonce={session.nonce}
        url={session.url}
        bridgeVersion={item.contribution.bridge_version ?? PLUGIN_WORKSPACE_PROTOCOL_VERSION}
        title={item.contribution.tooltip || item.pluginName}
        handler={handler}
        className="flex h-7 w-full min-w-0"
        frameClassName="h-7 w-full min-w-0 border-0 bg-transparent"
      />
    </div>
  );
}
