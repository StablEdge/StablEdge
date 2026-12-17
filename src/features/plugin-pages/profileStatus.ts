import {
  PLUGIN_WORKSPACE_ERROR,
  PLUGIN_WORKSPACE_METHOD,
} from "../../generated/pluginWorkspaceProtocol";
import { bridgeError, requiredString } from "../plugin-workspace/bridgeMessaging";
import {
  registerPluginSurfaceMethodHandler,
  type PluginSurfaceRequestHandler,
} from "../plugin-workspace/surface";
import {
  PLUGIN_PROFILE_STATUS_MAX_CHARS,
  PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS,
} from "./constants";
import { registerPluginWindowRelayHandler } from "../plugin-window/relay/relayHandlers";
import { pluginContributionKey } from "./pluginSurfaceCatalog";
import { usePluginSurfaceCatalogStore } from "./pluginSurfaceCatalogStore";

/** C0 / C1 控制字符与 Unicode 双向控制符：不显示，且可能被拿来伪造宿主文案的方向。 */
// eslint-disable-next-line no-control-regex
const INVISIBLE_CONTROL = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const WHITESPACE_RUN = /\s+/g;

/**
 * 插件状态文字 → 一行可显示的纯文本：去控制字符、空白折叠成单个空格、按码点截到上限。
 * 不做 HTML 转义——渲染端只把它作为 React 文本节点输出，`<b>` 之类原样显示为字符。
 */
export function sanitizeProfileStatusText(text: string): string {
  const singleLine = text.replace(INVISIBLE_CONTROL, " ").replace(WHITESPACE_RUN, " ").trim();
  return Array.from(singleLine).slice(0, PLUGIN_PROFILE_STATUS_MAX_CHARS).join("");
}

export interface ProfileStatusHandlerOptions {
  now?: () => number;
}

/** 按插件身份写一次状态文字；`pluginId` 只能来自宿主（surface 登记或窗口中继载荷）。 */
export type ProfileStatusWriter = (
  pluginId: string,
  params: Record<string, unknown>,
) => Promise<Record<string, never>>;

/**
 * `profile.set_status` 的裁决与写入：插件只能写自己 manifest `profile_items[]` 里声明过的项；
 * 没有声明信息条的插件一律拒绝。同一项两次写入间隔短于
 * {@link PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS} 时返回限流错误（主窗口里的界面与独立窗口共用一份计时）。
 */
export function createProfileStatusWriter(
  options: ProfileStatusHandlerOptions = {},
): ProfileStatusWriter {
  const now = options.now ?? Date.now;
  const lastWriteAt = new Map<string, number>();
  return async (pluginId, params) => {
    const itemId = requiredString(params.item_id, "item_id");
    const text = requiredString(params.text, "text");
    const store = usePluginSurfaceCatalogStore.getState();
    if (!store.loaded) await store.refresh();
    const { catalog } = usePluginSurfaceCatalogStore.getState();
    const owned = catalog.profileItems.filter((entry) => entry.pluginId === pluginId);
    if (owned.length === 0) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        "plugin does not declare profile_items",
      );
    }
    if (!owned.some((entry) => entry.item.id === itemId)) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_PERMISSION_DENIED,
        "profile item is not declared by this plugin",
      );
    }
    const key = pluginContributionKey(pluginId, itemId);
    const current = now();
    const previous = lastWriteAt.get(key);
    if (previous !== undefined && current - previous < PLUGIN_PROFILE_STATUS_MIN_INTERVAL_MS) {
      throw bridgeError(
        PLUGIN_WORKSPACE_ERROR.PLUGIN_WORKSPACE_RATE_LIMITED,
        "profile status updated too frequently",
      );
    }
    lastWriteAt.set(key, current);
    usePluginSurfaceCatalogStore.getState().setStatus(key, sanitizeProfileStatusText(text));
    return {};
  };
}

/** 主窗口里的界面（面板、整页、顶栏、编辑器标签）走的处理器：身份取 `context.pluginId`。 */
export function createProfileStatusHandler(
  options: ProfileStatusHandlerOptions = {},
): PluginSurfaceRequestHandler {
  const write = createProfileStatusWriter(options);
  return ({ envelope, context }) => write(context.pluginId, envelope.params);
}

/**
 * 在全局 surface router 上注册 `profile.set_status`，并登记同一份写入的窗口中继处理器：
 * 独立窗口、悬浮窗的调用经宿主转到这里，身份取宿主填的 `context.pluginId`（插件平台 #3）。
 * 只在主窗口装；返回注销函数。
 */
export function installProfileStatusHandler(options?: ProfileStatusHandlerOptions): () => void {
  const write = createProfileStatusWriter(options);
  const offSurface = registerPluginSurfaceMethodHandler(
    PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS,
    ({ envelope, context }) => write(context.pluginId, envelope.params),
  );
  const offRelay = registerPluginWindowRelayHandler(
    [PLUGIN_WORKSPACE_METHOD.PROFILE_SET_STATUS],
    (_method, params, context) => write(context.pluginId, params),
  );
  return () => {
    offRelay();
    offSurface();
  };
}
