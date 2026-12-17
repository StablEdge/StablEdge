import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Info, X } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PAGE_HEADER_SMALL_ICON_SIZE } from "../../shared/ui/pageHeaderStyles";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { STORAGE_KEY } from "../../platform/storage";
import { useConfigStore } from "../../stores/configStore";

/** 已关闭标记的取值。 */
const DISMISSED_VALUE = "1";

function readDismissed(): boolean {
  try {
    return (
      scopedLocalStorage.getItem(STORAGE_KEY.SE_KB_LEGACY_NOTICE_DISMISSED_V1) === DISMISSED_VALUE
    );
  } catch {
    return false;
  }
}

function writeDismissed(): void {
  try {
    scopedLocalStorage.setItem(STORAGE_KEY.SE_KB_LEGACY_NOTICE_DISMISSED_V1, DISMISSED_VALUE);
  } catch {
    // 存不下就下次再提示一次，不影响使用。
  }
}

/**
 * 「旧整机共享知识库已停用」一次性说明（0.4.5 P0，知识库改为按账号存放）。
 *
 * 显示条件由宿主判断（`legacySharedKbPresent`：本账号用按账号默认路径，且旧共享目录存在且
 * 非空）；前端只再挡一次外置路径并处理「已关闭」。关闭状态经 `scopedLocalStorage` 按账号记。
 */
export function LegacySharedKbNotice({ className }: { className?: string }) {
  const { t } = useTranslation("kb");
  const config = useConfigStore((s) => s.config);
  const [dismissed, setDismissed] = useState(readDismissed);

  if (!config?.legacySharedKbPresent || config.knowledgeBaseExternal || dismissed) return null;

  const dismiss = () => {
    writeDismissed();
    setDismissed(true);
  };

  return (
    <InlineAlert
      tone="info"
      role="status"
      className={className}
      icon={<Info size={PAGE_HEADER_SMALL_ICON_SIZE} />}
      actions={
        <button
          onClick={dismiss}
          className="rounded p-0.5 text-fg-muted hover:bg-surface-hover"
          title={t("local.legacyNotice.dismiss")}
          aria-label={t("local.legacyNotice.dismiss")}
        >
          <X size={PAGE_HEADER_SMALL_ICON_SIZE} />
        </button>
      }
    >
      <span className="break-all">
        {t("local.legacyNotice.body", { path: config.legacySharedKbPath })}
      </span>
    </InlineAlert>
  );
}
