/**
 * 编辑工作区标签的数据模型与纯函数辅助（与 `editorStore` 状态编排解耦）。
 *
 * 标签是 discriminated union：`FileEditorTab`（文件编辑）与 `BrowserEditorTab`
 * （内嵌浏览器页面），以 `kind` 为判别字段。统一以 `tab.id` 作为标签身份和
 * `activeKey`：文件标签 id **就是其绝对路径**（绝对路径不会以 `browser:` 开
 * 头，与浏览器命名空间天然不冲突，且让既有“按路径定位文件标签”的调用面零
 * 改动）；浏览器标签 id = `browser:<uuid>`。
 *
 * 本模块只含**纯函数**（id 构造 / 类型守卫 / 工厂 / URL 归一化），不触
 * 状态、不调 IPC，便于单测覆盖（方案 §测试门禁）。
 */
import { classifyFileKind, type EditorFileKind } from "../components/editor/fileKind";
import { tEditor } from "../i18n/t";
import {
  BROWSER_TAB_ID_PREFIX,
  BROWSER_WEBVIEW_LABEL_PREFIX,
  BROWSER_SITE_POLICY,
  BROWSER_TAB_STATE,
  HOME_TAB_ID,
  type EditorTabDeferred,
  type BrowserTabState,
  type BrowserSitePolicy,
} from "../components/editor/constants";
import { DEFAULT_BROWSER_IDENTITY_ID } from "../components/editor/browserIdentityConstants";

/** 取路径最后一段作为标签显示名（兼容 Windows `\` 与 POSIX `/`）。 */
export function baseName(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

/** 标签判别字段的全集（也是持久化校验与「固定到分屏」选单的数据源）。 */
// `terminal` 保留在历史布局绑定解析中，运行时标签已迁出编辑器。
export const EDITOR_TAB_KINDS = [
  "file",
  "browser",
  "sub_agent",
  "terminal",
  "home",
  "cicd_run",
] as const;

/** 标签判别字段。 */
export type EditorTabKind = (typeof EDITOR_TAB_KINDS)[number];

/**
 * 可被「固定到某个分屏」的标签种类。
 *
 * 排除 `home`：主页是空态占位单例，由 `FileEditorPanel` 在没有任何标签时自动补上，
 * 固定它没有意义。
 */
export const BINDABLE_TAB_KINDS = ["file", "browser", "sub_agent"] as const;

export function isEditorTabKind(value: unknown): value is EditorTabKind {
  return typeof value === "string" && (EDITOR_TAB_KINDS as readonly string[]).includes(value);
}

/**
 * 子代理标签 id 前缀：`subagent:<workerId>`。冒号命名空间与 `browser:` 同构，
 * 与文件标签的绝对路径天然不冲突。
 */
export const SUB_AGENT_TAB_ID_PREFIX = "subagent:";

interface BaseEditorTab {
  /** 统一标签身份（= `activeKey`）。 */
  id: string;
  kind: EditorTabKind;
  loading: boolean;
  error: string | null;
  /** 固定标签：排在所属分屏最前，批量关闭（关闭其他 / 右侧 / 全部）时保留。 */
  pinned?: boolean;
}

/** 文件编辑标签：承载现有文件编辑 / 预览 / 图片能力。 */
export interface FileEditorTab extends BaseEditorTab {
  kind: "file";
  path: string;
  name: string;
  /** 文件细分类型（text / image / csv / markdown / unsupported）。 */
  fileKind: EditorFileKind;
  /** 编辑中的文本（非 text 类型恒为空串）。 */
  content: string;
  /** 磁盘原文，用于脏标记比较与撤销。 */
  original: string;
  dirty: boolean;
  readOnly: boolean;
  saving: boolean;
  /** image 类型的 data URL。 */
  dataUrl: string | null;
  byteSize: number;
  /** 超过整文件读入上限：不加载内容，只显示占位（见 `isTooLargeToOpen`）。 */
  oversized: boolean;
  /** 上次读盘时的修改时间（Unix 毫秒）；二进制标签据此判断磁盘是否已变。 */
  modifiedMs: number | null;
  /** 启动恢复出的标签尚未读内容：auto 渲染到时加载，manual 等用户点「加载」；null 已加载。 */
  deferred: EditorTabDeferred | null;
  /**
   * 由插件编辑器渲染（方案 §3.4）：标签仍是文件标签，身份仍是路径，只是主体换成插件 iframe；
   * 宿主不读正文（`content` 恒空、`readOnly` 恒真），保存与重载都绕开内置路径。
   */
  pluginEditor?: PluginEditorBinding | null;
}

/** 文件标签绑定的插件编辑器；`instanceId` 在会话打开后由编辑器主体回填。 */
export interface PluginEditorBinding {
  pluginId: string;
  editorId: string;
  instanceId: string | null;
}

/** 浏览器标签：内嵌 WebView 渲染 URL。 */
export interface BrowserEditorTab extends BaseEditorTab {
  kind: "browser";
  /** 当前地址栏 / 页面 URL。 */
  url: string;
  title: string;
  favicon: string | null;
  /** 运行态：hot（实例存活）/ cold（仅元信息）。 */
  state: BrowserTabState;
  /** 站点级缓存 / profile 策略。 */
  policy: BrowserSitePolicy;
  /** 手动“保持活跃”：LRU 回收时优先豁免。 */
  keepAlive: boolean;
  /** 最后激活时间戳（ms），LRU 排序依据。 */
  lastAccessed: number;
  /** 内嵌 WebView label（= `browser-tab-<uuid>`），由宿主命令引用。 */
  webviewLabel: string;
  /**
   * 地址栏导航历史（仅记录用户在地址栏显式输入 / 后退前进的 URL；页面内链接
   * 跳转因 phase 1 未接导航事件不入栈）。`historyIndex` 指向当前 URL。
   */
  history: string[];
  historyIndex: number;
  /**
   * 所属浏览器身份 id（多身份 Cookie 隔离，见 `browserIdentityStore`）。
   * `"default"` 映射到现状共享 WebView2 环境（老用户会话兼容）；其余 id 对应
   * `{user_root}/browser_identities/<id>/` 独立 `data_directory`。已 hot 的
   * 标签不能动态换身份——切换身份等价于"关闭当前 WebView，用新身份重新创建"。
   */
  identityId: string;
}

/**
 * 子代理标签：实时渲染隐藏子线程 `subagent-{workerId}` 的执行实况
 * （thinking / 工具调用 / 汇报终稿），数据从 `useChatStore.segmentsByThread`
 * 取流（store 驱动 → 实时更新天然成立），本标签不持有内容运行态。
 */
export interface SubAgentEditorTab extends BaseEditorTab {
  kind: "sub_agent";
  /** sidecar worker_id（与 worker_* SSE 帧、隐藏子线程 id 对齐）。 */
  workerId: string;
  /** 标签显示名（任务摘要）。 */
  title: string;
}

/**
 * 主页标签：系统级编辑工作区主页（单例，固定 id = `home:main`）。不绑定项目、
 * 不持页面运行态，内容由 `EditorHomeTab` 静态渲染，故无 loading / 业务字段。
 */
export interface HomeEditorTab extends BaseEditorTab {
  kind: "home";
}

/** CI/CD 运行详情标签（`cicd_run:<仓库根>|<运行 id>`）：内容由 `features/cicd` 拉取，不持久化。 */
export interface CicdRunEditorTab extends BaseEditorTab {
  kind: "cicd_run";
  rootPath: string;
  runId: string;
  title: string;
}

export type EditorTab =
  | FileEditorTab
  | BrowserEditorTab
  | SubAgentEditorTab
  | HomeEditorTab
  | CicdRunEditorTab;

export function isCicdRunTab(tab: EditorTab): tab is CicdRunEditorTab {
  return tab.kind === "cicd_run";
}

/** 浏览器标签 id：`browser:<uuid>`。 */
export function browserTabId(uuid: string): string {
  return `${BROWSER_TAB_ID_PREFIX}${uuid}`;
}

/**
 * 从浏览器标签 id 还原宿主命令所需的 `tab_id`（uuid，kebab-safe，不含
 * 前缀；宿主据此拼出 `browser-tab-<uuid>` 的 WebView label）。
 */
export function browserWebviewTabId(id: string): string {
  return id.startsWith(BROWSER_TAB_ID_PREFIX) ? id.slice(BROWSER_TAB_ID_PREFIX.length) : id;
}

export function isFileTab(tab: EditorTab): tab is FileEditorTab {
  return tab.kind === "file";
}

export function isBrowserTab(tab: EditorTab): tab is BrowserEditorTab {
  return tab.kind === "browser";
}

export function isSubAgentTab(tab: EditorTab): tab is SubAgentEditorTab {
  return tab.kind === "sub_agent";
}

export function isHomeTab(tab: EditorTab): tab is HomeEditorTab {
  return tab.kind === "home";
}

/** 新建系统级主页标签（单例，固定 id；无加载/运行态）。 */
export function newHomeTab(): HomeEditorTab {
  return {
    id: HOME_TAB_ID,
    kind: "home",
    loading: false,
    error: null,
  };
}

/** 子代理标签 id：`subagent:<workerId>`。 */
export function subAgentTabId(workerId: string): string {
  return `${SUB_AGENT_TAB_ID_PREFIX}${workerId}`;
}

/** 新建一个子代理标签（数据从 chat store 取流，无加载态）。 */
export function newSubAgentTab(workerId: string, title: string): SubAgentEditorTab {
  return {
    id: subAgentTabId(workerId),
    kind: "sub_agent",
    workerId,
    title,
    loading: false,
    error: null,
  };
}

/** 新建一个文件标签（初始 loading，内容待异步填充）。 id 即绝对路径。 */
export function newFileTab(path: string): FileEditorTab {
  return {
    id: path,
    kind: "file",
    path,
    name: baseName(path),
    fileKind: classifyFileKind(path),
    loading: true,
    error: null,
    content: "",
    original: "",
    dirty: false,
    readOnly: false,
    saving: false,
    dataUrl: null,
    byteSize: 0,
    oversized: false,
    modifiedMs: null,
    deferred: null,
  };
}

/** `crypto.randomUUID` 在非安全上下文不可用时的回退（生成 kebab-safe id）。 */
function randomUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * 由 URL 推导浏览器标签显示名。
 *
 * 内嵌 WebView 不向外暴露 IPC（§6 安全隔离），拿不到页面真实 `document.title`，
 * 故标签名退而取 URL 中可读的部分：`http(s)` 用主机名（去 `www.`）、`file:` 用
 * 文件名、`about:`/`data:` 等回退到默认名。随地址变化即更新，标签名因此“会变”。
 */
export function deriveBrowserTitle(url: string): string {
  try {
    const u = new URL(url);
    if (u.protocol === "file:") {
      const segs = decodeURIComponent(u.pathname).split("/").filter(Boolean);
      return segs[segs.length - 1] || tEditor("browser.newTabTitle");
    }
    if (u.protocol === "http:" || u.protocol === "https:") {
      return u.hostname.replace(/^www\./, "") || tEditor("browser.newTabTitle");
    }
    return tEditor("browser.newTabTitle");
  } catch {
    return tEditor("browser.newTabTitle");
  }
}

/**
 * 新建一个浏览器标签。初始 `state = cold`（尚未创建 WebView）：保持不变量
 * “hot ⟺ 内嵌 WebView 实例存在”——激活并挂载时由 `ensureBrowserHot` 创建
 * WebView 后才转 hot。默认 external 策略。
 */
export function newBrowserTab(opts: {
  url: string;
  title?: string;
  policy?: BrowserSitePolicy;
  keepAlive?: boolean;
  uuid?: string;
  identityId?: string;
}): BrowserEditorTab {
  const uuid = opts.uuid ?? randomUuid();
  return {
    id: browserTabId(uuid),
    kind: "browser",
    url: opts.url,
    title: opts.title || deriveBrowserTitle(opts.url),
    favicon: null,
    loading: true,
    error: null,
    state: BROWSER_TAB_STATE.COLD,
    policy: opts.policy ?? BROWSER_SITE_POLICY.EXTERNAL,
    keepAlive: opts.keepAlive ?? false,
    lastAccessed: Date.now(),
    webviewLabel: `${BROWSER_WEBVIEW_LABEL_PREFIX}${uuid}`,
    identityId: opts.identityId ?? DEFAULT_BROWSER_IDENTITY_ID,
    history: [opts.url],
    historyIndex: 0,
  };
}

/**
 * LRU 回收选择：在 hot 浏览器标签超过 `maxHot` 时，挑出应降级（销毁 WebView →
 * cold）的标签。规则（方案 §4）：
 * - 当前激活标签永远保留 hot，不参与回收；
 * - 手动 `keepAlive` 的标签豁免回收；
 * - 其余 hot 标签按 `lastAccessed` 升序（最久未访问者优先）降级，直到 hot 数
 *   回落到 `maxHot`。
 *
 * 纯函数：只决策、不产生副作用，便于单测覆盖。
 */
export function selectHotTabsToDemote(
  tabs: readonly BrowserEditorTab[],
  activeId: string | null,
  maxHot: number,
): BrowserEditorTab[] {
  const hot = tabs.filter((t) => t.state === BROWSER_TAB_STATE.HOT);
  const overflow = hot.length - Math.max(0, maxHot);
  if (overflow <= 0) return [];
  const candidates = hot
    .filter((t) => t.id !== activeId && !t.keepAlive)
    .sort((a, b) => a.lastAccessed - b.lastAccessed);
  return candidates.slice(0, overflow);
}

// 地址纯函数拆到 `browserUrl.ts`；这里重导出，保持既有引用路径。
export { absolutePathToFileUrl, normalizeBrowserUrl, resolveAddressBarUrl } from "./browserUrl";
