/**
 * 输入框上沿、项目选择器旁的「能力」选择（向上展开）。
 *
 * 弹层由两块分开的面板组成：左边是技能，右边是插件。
 * - 技能：点选即在输入框里插入技能 chip，与输入 `/` 选择等价，发送时进入 `explicit_skills`。
 * - 插件：与顶栏插件切换器同源。无界面的对话插件点选接入 / 移出本对话（与输入框上方的
 *   插件 chip 同一份状态，常驻插件只展示）；工作区插件点选开 / 关其工作区；外置窗口
 *   插件点选开 / 关主窗口（见 `ChatCapabilityWindowRow`）。
 *   左「已启用」、右「可用」两列，底部是插件创作模式开关。
 *
 * 不开放插件的系统（`platform/hostPlugins.ts`）上只有技能这一块，插件面板连同创作模式开关都不画。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronUp, Hash, Puzzle, Sparkles } from "../../shared/ui/icons";
import { hostHasPlugins } from "../../platform/hostPlugins";
import { CascaderShell } from "../../shared/ui/overlay";
import { PluginIcon } from "../../features/knowledge-plugins/PluginIcon";
import { fetchSkillList, type SkillBrief } from "./chatHelpers";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_PANEL,
  CHAT_DROPDOWN_SECTION,
  CHAT_HEADER_CHIP,
  CHAT_HEADER_CHIP_HOVER,
} from "./dropdownStyles";
import { PluginStudioToggle } from "../../features/plugin-studio/PluginStudioToggle";
import { openPluginEntry } from "../../features/plugin-window/pluginEntryLaunch";
import { usePluginActivationStore } from "../../features/plugin-workspace/pluginActivationStore";
import {
  activatableLabel,
  pluginLabel,
  workspaceTitle,
} from "../../features/plugin-workspace/pluginWorkspaceLabels";
import { usePluginWorkspaceStore } from "../../features/plugin-workspace/pluginWorkspaceStore";
import { useActivationThreadKey } from "../../features/plugin-workspace/usePluginActivation";
import { ChatCapabilityWindowRow } from "./ChatCapabilityWindowRow";
import { isRowEnabled, useCapabilityPluginRows, type PluginRow } from "./chatCapabilityPluginRows";

const TRIGGER_CLASS = `${CHAT_HEADER_CHIP} ${CHAT_HEADER_CHIP_HOVER} shrink-0 text-fg-muted hover:text-fg`;
/** 分组标题只用浅字区分，不再划线（设计稿 `.panel .sec`）。 */
const SECTION_CLASS = `shrink-0 ${CHAT_DROPDOWN_SECTION}`;
/**
 * 列固定同高（不随条目数伸缩），列内各自滚动；矮屏退让到可用高度（扣除底部一行
 * 与面板上下各 4px 内衬）。
 */
const COLUMN_HEIGHT_STYLE = {
  height: "min(18rem, calc(var(--overlay-available-height) - 3.25rem))",
};
/**
 * 两块面板底部一行（技能提示 / 插件创作开关）：同为 `py-2` + 14px 图标的一行，
 * 两块面板因此等高。
 */
const FOOTER_CLASS = "mt-1 shrink-0 border-t border-chat-divider pt-1";
const OPTION_CLASS = `${CHAT_DROPDOWN_OPTION} ${CHAT_DROPDOWN_OPTION_HOVER} disabled:cursor-default`;
const PLUGIN_ROW_ICON_PX = 28;

function Column({
  label,
  empty,
  className = "",
  children,
}: {
  label: string;
  empty: string;
  className?: string;
  children: ReactNode[];
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`flex w-60 min-w-[9rem] flex-col ${className}`}
      style={COLUMN_HEIGHT_STYLE}
    >
      <div className={SECTION_CLASS}>{label}</div>
      <div className="sd-hover-scroll min-h-0 flex-1 overflow-y-auto">
        {children.length > 0 ? (
          children
        ) : (
          <div className="px-2.5 py-3 text-caption text-fg-subtle">{empty}</div>
        )}
      </div>
    </div>
  );
}

export function ChatCapabilityPicker({
  threadId,
  onPickSkill,
}: {
  threadId?: string | null;
  onPickSkill: (name: string) => void;
}) {
  const { t, i18n } = useTranslation("chat");
  const locale = i18n.language;
  const [open, setOpen] = useState(false);
  const [skills, setSkills] = useState<SkillBrief[] | null>(null);
  const showPlugins = hostHasPlugins();

  const threadKey = useActivationThreadKey(threadId);
  const rows = useCapabilityPluginRows(threadKey);
  const toggleForThread = usePluginActivationStore((state) => state.toggleForThread);
  const refresh = usePluginWorkspaceStore((state) => state.refresh);
  const closeWorkspace = usePluginWorkspaceStore((state) => state.close);
  // 已启用（接入本对话 / 已打开工作区或主窗口）在左、其余可用在右；状态变化后条目在两列之间移动。
  const enabled = rows.filter(isRowEnabled);
  const available = rows.filter((row) => !isRowEnabled(row));

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    // 每次打开都重读：安装 / 启停后不必等事件刷新。
    void refresh();
    void fetchSkillList()
      .then(setSkills)
      .catch(() => setSkills([]));
  };

  const renderPluginRow = (row: PluginRow) => {
    if (row.kind === "window") {
      return (
        <ChatCapabilityWindowRow
          key={row.leafId}
          row={row}
          threadKey={threadKey}
          locale={locale}
          className={OPTION_CLASS}
          iconSizePx={PLUGIN_ROW_ICON_PX}
        />
      );
    }
    if (row.kind === "workspace") {
      const { definition, leafId, opened } = row;
      return (
        <button
          key={leafId}
          type="button"
          role="option"
          aria-selected={opened}
          title={t(opened ? "picker.plugin.closeWorkspace" : "picker.plugin.openWorkspace")}
          // 与对话插件一致：点一下开 / 关，弹层保持展开便于连续调整。
          onClick={() =>
            void (opened ? closeWorkspace(leafId) : openPluginEntry({ definition, threadKey }))
          }
          className={OPTION_CLASS}
        >
          <PluginIcon
            pluginId={definition.pluginId}
            hasIcon={definition.hasIcon}
            sizePx={PLUGIN_ROW_ICON_PX}
          />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-fg">{workspaceTitle(definition, locale)}</span>
            <span className="block truncate text-micro text-fg-subtle">
              {pluginLabel(definition, locale)}
            </span>
          </span>
        </button>
      );
    }
    const { plugin, mode, active } = row.item;
    const resident = mode === "resident";
    return (
      <button
        key={plugin.pluginId}
        type="button"
        role="option"
        aria-selected={active}
        disabled={resident}
        title={resident ? t("picker.plugin.residentHint") : t("picker.plugin.toggleHint")}
        onClick={() => toggleForThread(threadKey, plugin.pluginId)}
        className={OPTION_CLASS}
      >
        <PluginIcon
          pluginId={plugin.pluginId}
          hasIcon={plugin.hasIcon}
          sizePx={PLUGIN_ROW_ICON_PX}
        />
        <span className="min-w-0 flex-1 truncate text-fg">{activatableLabel(plugin, locale)}</span>
        {resident && (
          <span className="shrink-0 text-micro text-success">{t("picker.plugin.resident")}</span>
        )}
      </button>
    );
  };

  const skillRows = (skills ?? []).map((skill) => (
    <button
      key={skill.name}
      type="button"
      role="option"
      aria-selected={false}
      title={skill.description || skill.name}
      onClick={() => {
        setOpen(false);
        onPickSkill(skill.name);
      }}
      className={OPTION_CLASS}
    >
      <Puzzle size={12} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-fg">{skill.name}</span>
        {skill.description && (
          <span className="block truncate text-micro text-fg-subtle">{skill.description}</span>
        )}
      </span>
    </button>
  ));

  return (
    <CascaderShell
      within="panel"
      open={open}
      onOpenChange={changeOpen}
      placement="top-start"
      // 外壳透明，只负责排布：两块面板各自有底色与浮层阴影，中间留出间距。
      className="flex items-stretch gap-2"
      style={{ maxWidth: "var(--overlay-available-width)" }}
      floatingProps={{ "data-testid": "capability-panel" }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          title={t("picker.capability.hint")}
          data-testid="chat-capability-picker"
          className={TRIGGER_CLASS}
        >
          <Sparkles size={12} className="shrink-0" />
          <span className="whitespace-nowrap">
            {enabled.length > 0
              ? t("picker.capability.labelCount", { count: enabled.length })
              : t("picker.capability.label")}
          </span>
          <ChevronUp
            size={12}
            className={`shrink-0 transition-transform ${open ? "" : "rotate-180"}`}
          />
        </button>
      )}
    >
      <div
        data-testid="capability-skills"
        className={`${CHAT_DROPDOWN_PANEL} flex min-w-0 shrink flex-col`}
      >
        <Column
          label={t("picker.skill.label")}
          empty={skills === null ? t("picker.loading") : t("picker.skill.empty")}
          className="w-64 min-w-[10rem]"
        >
          {skillRows}
        </Column>
        <div className={`${FOOTER_CLASS} flex items-center gap-2 px-2.5 pb-1.5 text-fg-subtle`}>
          <Hash size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t("picker.capability.skillHint")}</span>
        </div>
      </div>

      {showPlugins && (
        <div
          data-testid="capability-plugins"
          className={`${CHAT_DROPDOWN_PANEL} flex min-w-0 shrink flex-col`}
        >
          {rows.length === 0 ? (
            <div className="w-60 px-2.5 py-2 text-fg-subtle" style={COLUMN_HEIGHT_STYLE}>
              {t("picker.plugin.empty")}
            </div>
          ) : (
            // 与模型级联同构：左「已启用」、右「可用」两列并排，各自定高滚动；窄窗口按 min-w 收缩。
            <div className="flex min-w-0">
              <Column
                label={t("picker.plugin.sectionActive")}
                empty={t("picker.plugin.sectionActiveEmpty")}
                className="border-r border-chat-divider pr-1"
              >
                {enabled.map(renderPluginRow)}
              </Column>
              <Column
                label={t("picker.plugin.sectionAvailable")}
                empty={t("picker.plugin.sectionAvailableEmpty")}
                className="pl-1"
              >
                {available.map(renderPluginRow)}
              </Column>
            </div>
          )}
          <div className={FOOTER_CLASS}>
            <PluginStudioToggle />
          </div>
        </div>
      )}
    </CascaderShell>
  );
}
