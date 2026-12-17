import type { PluginType } from "./constants";
import type { PluginI18n } from "./i18n";
import type { PluginStarterCardsSummary } from "./starterCards";

export interface KnowledgePlugin {
  pluginId: string;
  /** manifest `name`：机器可读原名，仍作为兜底展示。 */
  name: string;
  /** 根级 `display_name`（与语言无关的兜底展示名）。 */
  displayName?: string;
  description?: string;
  /** 声明值或按 §3.5.2 派生的分类，恒有值。 */
  pluginType: PluginType;
  /** manifest 声明了可解析的图标资源；字节由 Host 受控读取，展示期 fail-soft。 */
  hasIcon: boolean;
  /** 插件私有 I18N 词条；每种语言独立完整，禁止跨语言借词。 */
  i18n?: PluginI18n;
  /** 语言标注（`i18n.languages[].label`）列表。 */
  languageLabels: string[];
  publisher?: string;
  /** 包带发布者签名（安装时已验）。缺省 = 未签名；内置插件的来源另由 `source` 判断。 */
  signed?: boolean;
  minimumAppVersion?: string;
  /** Unix 秒。 */
  installedAt?: number;
  updatedAt?: number;
  version: string;
  status: string;
  source: string;
  capabilities: string[];
  requestedPermissions?: string[];
  /** Host 当前记录中实际已授予的 workspace 权限（跨 workspace 去重）。 */
  grantedPermissions: string[];
  /**
   * 用户明确选择不授予的 workspace 权限名（设置里撤销过，或安装时取消了勾选）：至少在一个
   * workspace 上 `declined`、且在任何 workspace 上都没有授予；去重、排序。重装 / 升级时安装
   * 审阅框据此不再预勾外观项。适配层总会给出（旧宿主没有 `declined` 时为空）；缺失当空。
   */
  declinedWorkspacePermissions?: string[];
  /** 可由用户按 workspace 单独 grant/revoke 的 optional 权限。 */
  optionalWorkspacePermissions: string[];
  /** 可由用户统一 grant/revoke 的 optional Host 权限。 */
  optionalHostPermissions: string[];
  /** Manifest 中声明的 OS Keyring 凭据槽；这里只包含展示元数据。 */
  credentials?: Array<{
    id: string;
    label: string;
    kind: "static" | "oauth2";
    clientAuth?: "none" | "client_secret_post" | "client_secret_basic";
  }>;
  /** Host 当前持久化的权限决定。 */
  hostPermissions: Array<{ permission: string; granted: boolean }>;
  /** Manifest 声明了至少一个 Host 托管后台触发器。 */
  hasBackgroundTasks: boolean;
  /** manifest 中声明的 workspace id。 */
  workspaceIds: string[];
  /** 有主窗口的 workspace（判定见 `windowLaunch.ts`）：点入口以独立窗口打开，没有面板。 */
  launchWindowWorkspaceIds?: string[];
  hasWorkspaces: boolean;
  hasKnowledgeProviders: boolean;
  hasSkills: boolean;
  /** 新对话示例卡（`starterCardsSummary`）；没声明时为 null，旧数据缺省当没有。 */
  starterCards?: PluginStarterCardsSummary | null;
  /** manifest 声明的 Worker 与它申请的执行策略（实际是否授予以 Host 记录为准）。 */
  workers: KnowledgePluginWorker[];
  /** manifest `required_services[]`：哪个 Worker 要调哪个全局服务。 */
  requiredServices?: KnowledgePluginRequiredService[];
}

export interface KnowledgePluginRequiredService {
  serviceId: string;
  workerId: string;
}

export interface KnowledgePluginWorker {
  id: string;
  isolation: "sandboxed_plugin" | "dev_unrestricted";
  executionPolicy: "sandbox" | "trusted";
}
