import { useTranslation } from "react-i18next";
import { Terminal } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { ABILITY_CATALOG_GRID_CLASS } from "../../skills/AbilityCatalogPrimitives";
import {
  ABILITY_LOADED_HEADING_ICON_SIZE,
  AbilityLoadedHeading,
} from "../../skills/AbilityLoadedHeading";
import { CliToolCard } from "./CliToolCard";
import { CliToolDialogs } from "./CliToolDialogs";
import { CLI_CARD_MENU } from "./constants";
import { useCliActions } from "./useCliActions";
import { useCliTools } from "./useCliTools";

/**
 * 「已装载 › 全部」里的 CLI 区块（用户 11-24 定为方案 B）：和 CLI 页签同一份登记表（`cli_list`）、
 * 同一张完整卡片，相当于 CLI 页签的网格去掉扫描 / 添加工具栏。列出全部已登记的 CLI，停用的开关为关、
 * 未找到 / 出错的照卡片状态角标显示；点卡片原地打开编辑弹窗，开关与 ⋯ 与 CLI 页签一致。
 * 一个都没登记时整块不渲染，但弹窗照挂：删掉最后一个时确认框不能跟着消失。
 */
export function CliLoadedSection() {
  const { t } = useTranslation("skills");
  const { tools, replace } = useCliTools();
  const actions = useCliActions(replace);

  return (
    <>
      {tools.length > 0 && (
        <section className="space-y-4" data-testid="cli-loaded-section">
          <AbilityLoadedHeading
            icon={<Terminal size={ABILITY_LOADED_HEADING_ICON_SIZE} />}
            label={t("cli.tab")}
          />
          {actions.actionError && (
            <InlineAlert tone="danger" role="alert">
              {actions.actionError}
            </InlineAlert>
          )}
          <div className={ABILITY_CATALOG_GRID_CLASS}>
            {tools.map((tool) => (
              <CliToolCard
                key={tool.name}
                tool={tool}
                busy={actions.busyName === tool.name}
                onToggle={(next) => void actions.toggle(tool.name, next)}
                onMenu={(action) => actions.runMenu(tool, action)}
                onOpen={() => actions.runMenu(tool, CLI_CARD_MENU.EDIT)}
              />
            ))}
          </div>
        </section>
      )}
      <CliToolDialogs actions={actions} />
    </>
  );
}
