import { useTranslation } from "react-i18next";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { Cpu } from "../../shared/ui/icons";
import { useModelStore } from "../../stores/modelStore";
import { openSettingsPage } from "../settings/ui/settingsPageNav";
import { ME_MODEL_SETTINGS_PAGE } from "./meErrorText";

export const ME_MODEL_TITLEBAR_BUTTON_TEST_ID = "me-model-titlebar-button";
export const ME_MODEL_TITLEBAR_DOT_TEST_ID = "me-model-titlebar-dot";

/**
 * 顶部栏「模型」按钮（StablEdge Me，用户 12-12 定：放在「文件」和「插件」中间）：
 * 点一下直接打开「设置 › 模型」；模型目录读完仍为空时右上角亮一个提示点。
 * 不是菜单，不带下拉箭头。团队版不渲染。
 * 必须带 `data-window-control`：标题栏按下鼠标就开始拖窗口，没标记的按钮点了没反应（P-017#1）。
 */
export function MeModelTitlebarButton() {
  if (!BUILD_CAPS.LOCAL_MODEL_CORE) return null;
  return <MeModelTitlebarButtonInner />;
}

function MeModelTitlebarButtonInner() {
  const { t } = useTranslation(["settings", "chat"]);
  const empty = useModelStore((s) => !s.loading && s.models.length === 0);
  const hint = t("chat:errors.actions.openModelSettings");
  return (
    <button
      type="button"
      data-window-control="true"
      data-testid={ME_MODEL_TITLEBAR_BUTTON_TEST_ID}
      onClick={() => openSettingsPage(ME_MODEL_SETTINGS_PAGE)}
      title={hint}
      aria-label={hint}
      className="relative flex h-7 items-center gap-1.5 rounded-md px-2 text-body font-medium text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
    >
      <Cpu size={14} />
      <span>{t("settings:nav.model")}</span>
      {empty ? (
        <span
          data-testid={ME_MODEL_TITLEBAR_DOT_TEST_ID}
          aria-hidden
          className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-brand"
        />
      ) : null}
    </button>
  );
}
