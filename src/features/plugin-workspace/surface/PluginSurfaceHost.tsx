import { AlertTriangle, Loader2 } from "../../../shared/ui/icons";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_EVENT,
  PLUGIN_WORKSPACE_METHOD,
} from "../../../generated/pluginWorkspaceProtocol";
import { selectIsDark, useThemeStore } from "../../../stores/themeStore";
import { usePluginSurfaceThemeVars } from "../../theme/store/usePluginSurfaceThemeVars";
import {
  bridgeDeadlineMs,
  bridgeError,
  payloadTooLargeError,
  postBridgeError,
  postBridgeEvent,
  postBridgeResponse,
  withTimeout,
} from "../bridgeMessaging";
import {
  BRIDGE_PARSE_STATUS,
  isTrustedPluginBridgeMessage,
  parsePluginBridgeMessage,
} from "../bridgeValidation";
import { createBridgeRequestGate } from "./bridgeRequestGate";
import { createBridgeUserActivation } from "./bridgeUserActivation";
import {
  PLUGIN_SURFACE_ALLOW,
  PLUGIN_SURFACE_CRASH_MODE,
  PLUGIN_SURFACE_DEFAULT_CRASH_MODE,
  PLUGIN_SURFACE_SANDBOX,
  pluginSurfaceTheme,
  type PluginSurfaceCrashMode,
  type PluginSurfaceHostKind,
} from "./pluginSurfaceConstants";
import { dispatchPluginSurfaceRequest } from "./pluginSurfaceDispatch";
import { isPluginSurfaceLive, registerPluginSurface } from "./pluginSurfaceRegistry";
import type {
  PluginSurfaceContext,
  PluginSurfaceHandle,
  PluginSurfaceLocaleBundle,
  PluginSurfaceMethodRouter,
  PluginSurfaceRequestHandler,
} from "./pluginSurfaceTypes";
import { isPluginSurfaceUrl } from "./pluginSurfaceUrl";
import { retainPluginSurfaceMessaging } from "./surfaceMessagingRuntime";
import { currentPluginSurfaceMethodRouter } from "./surfaceMethodRouter";
import { createWorkerLifecycleReplay } from "./workerLifecycleReplay";

const CRASH_CARD_DEFAULT_CLASS = "flex flex-col items-center gap-2";

export interface PluginSurfaceHostProps {
  pluginId: string;
  /** surface 加载的 workspace id（顶栏为 item id）。 */
  workspaceId: string;
  /** 宿主签发的实例 id，是 surface 的唯一身份；换 instance 等于换一个 iframe。 */
  instanceId: string;
  surfaceKind: PluginSurfaceHostKind;
  /** 会话 nonce：入站报文必须原样带回。 */
  nonce: string;
  /** Security Gateway 插件 UI 端口发出的会话 URL（含一次性 token）。 */
  url: string;
  /** manifest 声明的 bridge 协议版本。 */
  bridgeVersion: string;
  /** iframe 的无障碍标题。 */
  title: string;
  /** 位置专属的 bridge 方法处理器。 */
  handler: PluginSurfaceRequestHandler;
  /** 打开方给的初始上下文，`bridge.ready` 以 `initial_context` 下发。 */
  initialContext?: Record<string, unknown>;
  /** 覆盖全局注入的 `window.*` / `profile.set_status` router。 */
  methodRouter?: PluginSurfaceMethodRouter;
  /** 给出时，语言切换后下发 `host.locale_changed`（插件包内词条）。 */
  loadLocaleBundle?: (language: string) => Promise<PluginSurfaceLocaleBundle>;
  /** 每个失败请求都会回调（错误仍照常回给插件），如会话过期时转恢复态。 */
  onRequestError?: (error: unknown) => void;
  /** 插件报告崩溃。 */
  onCrash?: (message: string) => void;
  /** 缺省按 surfaceKind 取 {@link PLUGIN_SURFACE_DEFAULT_CRASH_MODE}。 */
  crashMode?: PluginSurfaceCrashMode;
  /** 加载完成前是否显示转圈。 */
  showLoadingIndicator?: boolean;
  className?: string;
  /** 崩溃占位的内容卡片样式（透明无框窗口只许一张居中圆角小卡片）。 */
  crashCardClassName?: string;
  frameClassName?: string;
  frameStyle?: CSSProperties;
  /** 盖在 iframe 上的浮层（拖放高亮等）。 */
  children?: ReactNode;
  ref?: Ref<PluginSurfaceHandle>;
}

/**
 * 与「出现位置」无关的插件 UI 宿主：sandbox iframe、bridge 收发与校验、
 * nonce / instance 会话校验、去重限流、主题与语言推送、崩溃占位。
 *
 * 会话的开 / 关（Rust 侧 token 签发与吊销）归调用方：侧栏面板归 store，顶栏归自身，
 * 窗口壳页归 bootstrap。本组件卸载（或换 instance）后立即从前端登记表注销，
 * 之后该 instance 的入站报文与迟到的应答一律丢弃。
 */
export function PluginSurfaceHost(props: PluginSurfaceHostProps) {
  const { pluginId, workspaceId, instanceId, surfaceKind, nonce, url, bridgeVersion } = props;
  const { t, i18n } = useTranslation("workspace");
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loadedInstance, setLoadedInstance] = useState<string | null>(null);
  const [crashedInstance, setCrashedInstance] = useState<string | null>(null);
  const loaded = loadedInstance === instanceId;
  const crashed = crashedInstance === instanceId;
  const isDark = useThemeStore(selectIsDark);
  const themeVars = usePluginSurfaceThemeVars(); // 用户主题的 `--se-*`，见该 hook。
  const crashMode = props.crashMode ?? PLUGIN_SURFACE_DEFAULT_CRASH_MODE[surfaceKind];
  const urlAllowed = isPluginSurfaceUrl(url);

  // W4：只要有存活 surface，就注册 `surface.post_message` 并订阅跨窗口消息。
  useEffect(() => retainPluginSurfaceMessaging(), []);

  // 回调与初始上下文走 latest-ref：它们换身份不该让 bridge 监听重挂（重挂窗口里会丢报文）。
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });

  // 所有宿主事件都经补发器投递：握手后补发 Worker 状态时要知道哪些 Worker 已先收到实时事件。
  const replay = useMemo(
    () =>
      createWorkerLifecycleReplay(instanceId, (event, payload) =>
        postBridgeEvent(iframeRef.current, { instance_id: instanceId }, event, payload),
      ),
    [instanceId],
  );
  const handle = useMemo<PluginSurfaceHandle>(() => ({ postEvent: replay.postEvent }), [replay]);
  useImperativeHandle(props.ref, () => handle, [handle]);

  // Bridge 必须在 iframe 有机会执行注入 SDK 之前监听：本地插件 UI 端口加载极快，
  // 普通 useEffect 要到绘制后才运行，首个 bridge.ready 可能已经发出且永不重试。
  useLayoutEffect(() => {
    if (!urlAllowed) return;
    const context: PluginSurfaceContext = {
      pluginId,
      workspaceId,
      instanceId,
      surfaceKind,
      initialContext: latest.current.initialContext,
    };
    const unregister = registerPluginSurface(context, nonce, handle);
    const gate = createBridgeRequestGate();
    const activation = createBridgeUserActivation({ pluginId, surfaceKind });
    const session = { instance_id: instanceId, nonce };
    const onMessage = (event: MessageEvent) => {
      const frameWindow = iframeRef.current?.contentWindow ?? null;
      if (!frameWindow || event.source !== frameWindow) return;
      const parsed = parsePluginBridgeMessage(event.data);
      if (parsed.status === BRIDGE_PARSE_STATUS.INVALID) return;
      const identity = parsed.status === BRIDGE_PARSE_STATUS.OK ? parsed.envelope : parsed.identity;
      // 身份核对不过一律静默丢弃（含超限与畸形报文），绝不给不可信来源回包。
      if (
        !isTrustedPluginBridgeMessage(event.source, frameWindow, identity, session, bridgeVersion)
      ) {
        return;
      }
      if (!isPluginSurfaceLive(instanceId, nonce)) return;
      const rejected = gate.admit(identity.request_id);
      if (rejected) {
        postBridgeError(iframeRef.current, session, identity.request_id, rejected);
        return;
      }
      if (parsed.status === BRIDGE_PARSE_STATUS.TOO_LARGE) {
        const tooLarge = payloadTooLargeError(parsed.limitBytes);
        postBridgeError(iframeRef.current, session, identity.request_id, tooLarge);
        return;
      }
      if (parsed.status === BRIDGE_PARSE_STATUS.MALFORMED) {
        const invalid = bridgeError(
          PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_INVALID_REQUEST,
          parsed.reason,
        );
        postBridgeError(iframeRef.current, session, identity.request_id, invalid);
        return;
      }
      // user_activated 以浏览器附在消息事件上的激活状态为准，插件自报不算数（Q-69）。
      const envelope = activation.verify(event, parsed.envelope);
      const current = latest.current;
      const request = {
        envelope,
        context: { ...context, initialContext: current.initialContext },
      };
      const work = dispatchPluginSurfaceRequest(request, {
        handler: current.handler,
        router: current.methodRouter ?? currentPluginSurfaceMethodRouter(),
        onCrash: (message) => {
          if (crashMode === PLUGIN_SURFACE_CRASH_MODE.PLACEHOLDER) setCrashedInstance(instanceId);
          latest.current.onCrash?.(message);
        },
      });
      void withTimeout(work, bridgeDeadlineMs(envelope.method, envelope.params))
        .then((result) => {
          if (!isPluginSurfaceLive(instanceId, nonce)) return;
          postBridgeResponse(iframeRef.current, session, envelope.request_id, result);
          if (envelope.method === PLUGIN_WORKSPACE_METHOD.BRIDGE_READY) {
            replay.afterBridgeReady(() => isPluginSurfaceLive(instanceId, nonce));
          }
        })
        .catch((error: unknown) => {
          if (isPluginSurfaceLive(instanceId, nonce)) {
            postBridgeError(iframeRef.current, session, envelope.request_id, error);
          }
          latest.current.onRequestError?.(error);
        });
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      unregister();
    };
  }, [
    bridgeVersion,
    crashMode,
    handle,
    instanceId,
    nonce,
    pluginId,
    replay,
    surfaceKind,
    urlAllowed,
    workspaceId,
  ]);

  useEffect(() => {
    if (!loaded) return;
    handle.postEvent(PLUGIN_WORKSPACE_EVENT.HOST_THEME_CHANGED, {
      theme: pluginSurfaceTheme(isDark),
      ...(themeVars ? { vars: themeVars } : {}),
    });
  }, [handle, isDark, loaded, themeVars]);

  // 语言切换：只下发该插件包内词条；宿主全局 i18next 不参与合并。
  const hasLocaleLoader = props.loadLocaleBundle !== undefined;
  useEffect(() => {
    const load = latest.current.loadLocaleBundle;
    if (!loaded || !hasLocaleLoader || !load) return;
    let alive = true;
    void load(i18n.language).then((bundle) => {
      if (alive) handle.postEvent(PLUGIN_WORKSPACE_EVENT.HOST_LOCALE_CHANGED, bundle);
    });
    return () => {
      alive = false;
    };
  }, [handle, hasLocaleLoader, i18n.language, loaded]);

  if (crashed || !urlAllowed) {
    return (
      <div
        className={`flex h-full w-full flex-col items-center justify-center gap-2 p-6 text-center ${props.className ?? ""}`}
        data-plugin-surface-crashed={instanceId}
      >
        <div className={props.crashCardClassName ?? CRASH_CARD_DEFAULT_CLASS}>
          <AlertTriangle size={20} className="text-warning" />
          <p className="text-body text-fg">{t("pluginSurface.crashed")}</p>
          <p className="text-caption text-fg-muted">{t("pluginSurface.crashedHint")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={props.className ?? "relative h-full w-full"} data-plugin-surface={surfaceKind}>
      {props.showLoadingIndicator && !loaded && (
        <div className="absolute inset-0 flex items-center justify-center text-fg-muted">
          <Loader2 size={20} className="animate-spin" />
        </div>
      )}
      <iframe
        ref={iframeRef}
        key={instanceId}
        src={url}
        title={props.title}
        sandbox={PLUGIN_SURFACE_SANDBOX[surfaceKind]}
        allow={PLUGIN_SURFACE_ALLOW[surfaceKind]}
        referrerPolicy="no-referrer"
        className={props.frameClassName ?? "relative h-full w-full border-0 bg-transparent"}
        style={props.frameStyle}
        data-plugin-surface-instance={instanceId}
        onLoad={() => setLoadedInstance(instanceId)}
      />
      {props.children}
    </div>
  );
}
