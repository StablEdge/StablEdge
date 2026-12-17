/**
 * 导入按钮下面的两样东西（Q-150 / Q-151），添加账号表单和连接向导共用：
 * - 高级选项「跟随 GitHub CLI 的登录」（只有 gh 有；默认不勾，导入的是另存的副本）；
 * - 导入失败的提示；命令行工具里是短期令牌时，旁边当场给退路（设备码登录或粘贴个人令牌）。
 */
import { useTranslation } from "react-i18next";
import type { ImportFallback } from "../../../git-actions/forgeCliImport";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SETTINGS_LINK_BUTTON_CLASS } from "../../ui/settingsStyles";
import type { ForgeCliImportState } from "./useForgeCliImport";

/** 退路按钮上的字；粘贴令牌这条退路第一步就是去创建令牌，用的是「打开创建令牌页」同一句。 */
const FALLBACK_LABEL: Record<ImportFallback, string> = {
  device: "forge.quick.fallbackDevice",
  token: "forge.quick.tokenPage",
};

export function ForgeCliImportExtras({
  cli,
  testIdPrefix,
  onFallback,
}: {
  cli: ForgeCliImportState;
  /** 两处的测试标识各带自己的前缀（`forge` / `connect-wizard`）。 */
  testIdPrefix: string;
  /** 用户点了退路：由所在的界面去开设备码登录，或把人带到粘贴令牌的地方。 */
  onFallback: (fallback: ImportFallback) => void;
}) {
  const { t } = useTranslation(["settings", "workspace"]);
  const { error, fallback } = cli;
  return (
    <>
      {cli.tool === "gh" ? (
        <label className="flex items-start gap-2 text-caption text-fg-secondary">
          <input
            type="checkbox"
            data-testid={`${testIdPrefix}-gh-reference`}
            className="mt-0.5"
            checked={cli.reference}
            disabled={cli.busy}
            onChange={(e) => cli.setReference(e.target.checked)}
          />
          <span className="min-w-0">
            {t("forge.quick.ghReference")}
            <span className="block text-fg-subtle">{t("forge.quick.ghReferenceHint")}</span>
          </span>
        </label>
      ) : null}
      {error ? (
        <InlineAlert
          tone="danger"
          role="alert"
          actions={
            fallback ? (
              <button
                type="button"
                data-testid={`${testIdPrefix}-import-fallback`}
                data-fallback={fallback}
                onClick={() => onFallback(fallback)}
                className={SETTINGS_LINK_BUTTON_CLASS}
              >
                {t(FALLBACK_LABEL[fallback])}
              </button>
            ) : undefined
          }
        >
          <span data-testid={`${testIdPrefix}-import-error`} title={error.detail}>
            {t(`workspace:${error.key}`, error.params)}
          </span>
        </InlineAlert>
      ) : null}
    </>
  );
}
