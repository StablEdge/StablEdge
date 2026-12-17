import { useTranslation } from "react-i18next";
import { pluginDescription, pluginDisplayName } from "../../entities/knowledge-plugin/display";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import { formatPluginTypeLabel } from "../../entities/knowledge-plugin/permissionLabels";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { showsActivationModeField } from "../plugin-workspace/pluginActivationStore";
import { PluginActivationModeField } from "./PluginActivationModeField";
import { PluginBackgroundTasks } from "./PluginBackgroundTasks";
import { PluginCredentials } from "./PluginCredentials";
import { PluginAbilityIcons } from "./PluginAbilityIcons";
import { pluginAbilityLines } from "./pluginDetailModel";
import { PluginIcon } from "./PluginIcon";
import { PluginLocalAccessSection } from "./PluginLocalAccessSection";
import { PluginServiceGrants } from "./PluginServiceGrants";
import { PluginTechInfo } from "./PluginTechInfo";
import { PluginWorkspacePermissions } from "./PluginWorkspacePermissions";
import { useWorkerPolicyGrants } from "./useWorkerPolicyGrants";

const HEADER_ICON_PX = 28;
const META_SEPARATOR = " · ";
const VERSION_PREFIX = "v";

/**
 * 点插件卡片打开的详情（用户 12-02 改版）：
 * 头部是图标、显示名、简介和一行「发布者 · 版本 · 类型」；「能做什么」不单列一节，改成
 * 关闭按钮下方靠右的一排线性图标（悬停显示原句），窄窗口时挪到「发布者 · 版本」那一行的行尾。
 * 下面按「权限 → 操作这台电脑 → 使用方式 → 凭据 / 后台任务」分节，空节不显示；
 * 插件 id、Worker、策略名这些内部名称只放在最下面默认收起的「技术信息」里。
 */
export function PluginDetailModal({
  plugin,
  busy,
  onClose,
  onPermissionsChanged,
}: {
  plugin: KnowledgePlugin;
  busy: string | null;
  onClose: () => void;
  onPermissionsChanged: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation("kb");
  const locale = i18n.language;
  const name = pluginDisplayName(plugin, locale);
  const description = pluginDescription(plugin, locale);
  const disabled = busy !== null;
  const policy = useWorkerPolicyGrants(plugin);
  const abilities = pluginAbilityLines(plugin, t);
  const abilitiesLabel = t("plugins.detail.section.abilities");
  const metaLine = [
    plugin.publisher,
    `${VERSION_PREFIX}${plugin.version}`,
    formatPluginTypeLabel(plugin.pluginType, t),
  ]
    .filter(Boolean)
    .join(META_SEPARATOR);

  return (
    // 高度跟着内容走，封顶在 workspace 档高度，超出只让正文滚动（用户 12-02）。
    <AppModal variant="workspace" heightClassName="max-h-modal-lg" onClose={onClose}>
      <AppModalHeader
        icon={
          <PluginIcon
            pluginId={plugin.pluginId}
            hasIcon={plugin.hasIcon}
            sizePx={HEADER_ICON_PX}
            alt={name}
          />
        }
        title={name}
        description={description}
        closeLabel={t("detail.close")}
        className="@container"
        // 宽时在 × 下面，窄时在元信息行尾；两处只会显示一处（另一处 display:none，不进无障碍树）。
        closeAside={
          abilities.length > 0 && (
            <PluginAbilityIcons
              abilities={abilities}
              label={abilitiesLabel}
              testId="plugin-ability"
              className="hidden max-w-24 justify-end @2xl:flex"
            />
          )
        }
        meta={
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1" data-testid="plugin-detail-meta">
              {metaLine}
            </span>
            <PluginAbilityIcons
              abilities={abilities}
              label={abilitiesLabel}
              testId="plugin-ability-inline"
              className="shrink-0 justify-end @2xl:hidden"
            />
          </div>
        }
      />
      <AppModalBody>
        <div className="space-y-5">
          <PluginWorkspacePermissions
            plugin={plugin}
            disabled={disabled}
            onChanged={onPermissionsChanged}
          />
          <PluginLocalAccessSection plugin={plugin} disabled={disabled} policy={policy} />
          <PluginServiceGrants plugin={plugin} disabled={disabled} />
          {showsActivationModeField(plugin) && <PluginActivationModeField plugin={plugin} />}
          {(plugin.credentials ?? []).length > 0 && (
            <PluginCredentials plugin={plugin} disabled={disabled} />
          )}
          {plugin.hasBackgroundTasks && (
            <PluginBackgroundTasks plugin={plugin} disabled={disabled} />
          )}
          <PluginTechInfo plugin={plugin} disabled={disabled} policy={policy} />
        </div>
      </AppModalBody>
    </AppModal>
  );
}
