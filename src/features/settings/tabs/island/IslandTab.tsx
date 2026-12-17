import { Orbit } from "../../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useUiPreferences } from "../../../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../../../stores/workspaceStore";
import { logger } from "../../../../platform/log";
// 直接指到子模块而不是 features/island 的 barrel：barrel 会把胶囊（含 ChatThreadView
// 与编辑器）拖进设置页的依赖图。
import { chooseIslandWorkspace } from "../../../../features/island/islandController";
import {
  ISLAND_AUTO_COLLAPSE_OFF,
  ISLAND_AUTO_COLLAPSE_ON,
  ISLAND_BROWSER_MODES,
  ISLAND_SIZE_METRICS,
  ISLAND_SIZE_NAMES,
  parseIslandAutoCollapse,
  parseIslandBrowserMode,
  parseIslandSizeName,
  PREF_KEY_ISLAND_AUTO_COLLAPSE,
  PREF_KEY_ISLAND_BROWSER_MODE,
  PREF_KEY_ISLAND_SIZE,
  PREF_KEY_ISLAND_WORKSPACE,
} from "../../../../features/island/islandPrefs";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsSelectRow,
  SettingsTabLayout,
  SettingsToggleRow,
} from "../../ui/SettingsRows";

/**
 * 通用 › 岛：桌面球形态的工作目录与尺寸档位。岛里能用的浏览器（`IslandBrowserSection`）
 * 挪到「浏览器 › Agent 用浏览器」，和 Agent 浏览器的其它策略放在一起。
 *
 * 这里只读写 `island.*` 本地偏好，不直接改窗口几何——尺寸在下次进岛时由
 * `islandController` 随 `window_set_form` 下发；浏览器工具范围由宿主侧
 * `agent_browser::island_mode` 读同一个键强制。
 *
 * 12-01：「工作区」一节只有一行「工作目录」，并进「桌面小球」，一页只留一节。
 */
export function IslandTab() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  // 工作目录要同时订阅偏好与项目列表：目录被删掉后应显示"未设置"。
  const workspaceUuid = useUiPreferences((s) => s.values[PREF_KEY_ISLAND_WORKSPACE]);
  const workspaces = useWorkspaceStore((s) => s.state?.workspaces);
  const workspace = workspaceUuid ? workspaces?.find((w) => w.uuid === workspaceUuid) : undefined;
  const size = parseIslandSizeName(useUiPreferences((s) => s.values[PREF_KEY_ISLAND_SIZE]));
  const autoCollapse = parseIslandAutoCollapse(
    useUiPreferences((s) => s.values[PREF_KEY_ISLAND_AUTO_COLLAPSE]),
  );

  const changeWorkspace = () => {
    void chooseIslandWorkspace(t("island.workspace.pickTitle")).catch((e) =>
      logger.error("change island workspace failed:", e),
    );
  };

  const metrics = ISLAND_SIZE_METRICS[size];

  return (
    <SettingsTabLayout>
      <SettingsSection title={t("island.orb.section")} icon={<Orbit size={16} />}>
        <SettingsControlRow
          title={t("island.workspace.title")}
          description={t("island.workspace.desc")}
          hint={
            <span className="break-all font-mono" title={workspace?.path}>
              {workspace?.path ?? t("island.workspace.notSet")}
            </span>
          }
        >
          <SettingsActionButton onClick={changeWorkspace}>
            {workspace ? t("island.workspace.change") : t("island.workspace.choose")}
          </SettingsActionButton>
        </SettingsControlRow>
        <SettingsSelectRow
          title={t("island.size.title")}
          description={t("island.size.desc")}
          hint={
            <span className="font-mono">
              {metrics.ball}px · {metrics.capsuleWidth}×{metrics.capsuleHeight}
            </span>
          }
          value={size}
          options={ISLAND_SIZE_NAMES.map((name) => ({
            value: name,
            label: t(`island.size.option.${name}`),
          }))}
          onChange={(next) => setPref(PREF_KEY_ISLAND_SIZE, next)}
        />
        <SettingsToggleRow
          title={t("island.autoCollapse.title")}
          description={t("island.autoCollapse.desc")}
          checked={autoCollapse}
          onChange={(next) =>
            setPref(
              PREF_KEY_ISLAND_AUTO_COLLAPSE,
              next ? ISLAND_AUTO_COLLAPSE_ON : ISLAND_AUTO_COLLAPSE_OFF,
            )
          }
        />
      </SettingsSection>
    </SettingsTabLayout>
  );
}

/**
 * 岛里 agent 能用哪些浏览器：宿主 `agent_browser::island_mode` 读同一个键强制。
 * 12-01：只有一行，不再挂「浏览器工具」小节标题。
 */
export function IslandBrowserSection() {
  const { t } = useTranslation("settings");
  const setPref = useUiPreferences((s) => s.set);
  const browserMode = parseIslandBrowserMode(
    useUiPreferences((s) => s.values[PREF_KEY_ISLAND_BROWSER_MODE]),
  );
  return (
    <SettingsSection>
      <SettingsSelectRow
        title={t("island.browser.title")}
        description={t("island.browser.desc")}
        value={browserMode}
        options={ISLAND_BROWSER_MODES.map((mode) => ({
          value: mode,
          label: t(`island.browser.option.${mode}`),
        }))}
        onChange={(next) => setPref(PREF_KEY_ISLAND_BROWSER_MODE, next)}
      />
    </SettingsSection>
  );
}
