import { useTranslation } from "react-i18next";
import { Plus, ScanSearch, Terminal } from "../../../shared/ui/icons";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import {
  ABILITY_CATALOG_GRID_CLASS,
  AbilityCatalogLoading,
} from "../../skills/AbilityCatalogPrimitives";
import { CliToolCard } from "./CliToolCard";
import { CliToolDialogs } from "./CliToolDialogs";
import {
  CLI_CARD_MENU,
  CLI_EMPTY_CLASS,
  CLI_EMPTY_ICON_SIZE,
  CLI_EMPTY_ICON_STROKE,
  CLI_ICON_SIZE,
} from "./constants";
import { useCliActions } from "./useCliActions";
import { useCliTools } from "./useCliTools";

/**
 * 能力页 › CLI：扫描本机 / 手动添加入口、条目卡片网格，以及添加编辑弹窗与删除确认。
 * 列表随 `cli_catalog_changed` 刷新；写命令返回的全量列表直接换上。
 */
export function CliSection() {
  const { t } = useTranslation("skills");
  const { tools, loaded, error, replace } = useCliTools();
  const actions = useCliActions(replace);
  const { busyName, scanning, actionError } = actions;

  return (
    <div className="space-y-4" data-testid="cli-section">
      <div className="flex items-center gap-2">
        <h3 className="text-subtitle font-semibold text-fg">{t("cli.title")}</h3>
        <span className="ml-auto flex gap-2">
          <button
            type="button"
            onClick={() => void actions.scan()}
            disabled={scanning}
            className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
          >
            <ScanSearch size={CLI_ICON_SIZE} />
            {scanning ? t("cli.action.scanning") : t("cli.action.scan")}
          </button>
          <button type="button" onClick={actions.openAdd} className={PAGE_PRIMARY_BUTTON_CLASS}>
            <Plus size={CLI_ICON_SIZE} />
            {t("cli.action.addManual")}
          </button>
        </span>
      </div>
      {(error || actionError) && (
        <InlineAlert tone="danger" role="alert">
          {actionError ?? error}
        </InlineAlert>
      )}
      {!loaded ? (
        <AbilityCatalogLoading />
      ) : tools.length === 0 ? (
        <EmptyState
          className={CLI_EMPTY_CLASS}
          icon={<Terminal size={CLI_EMPTY_ICON_SIZE} strokeWidth={CLI_EMPTY_ICON_STROKE} />}
          title={t("cli.empty.title")}
          description={t("cli.empty.hint")}
        />
      ) : (
        <div className={ABILITY_CATALOG_GRID_CLASS}>
          {tools.map((tool) => (
            <CliToolCard
              key={tool.name}
              tool={tool}
              busy={busyName === tool.name}
              onToggle={(next) => void actions.toggle(tool.name, next)}
              onMenu={(action) => actions.runMenu(tool, action)}
              onOpen={() => actions.runMenu(tool, CLI_CARD_MENU.EDIT)}
            />
          ))}
        </div>
      )}
      <CliToolDialogs actions={actions} />
    </div>
  );
}
