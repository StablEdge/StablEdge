import { FolderOpen } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { OfficeOpenExternalButton } from "../../../components/editor/office/OfficeOpenExternalButton";
import { logger } from "../../../platform/log";
import { revealPath } from "../../open-with/openWith";
import { XlsxUseLegacyButton } from "./XlsxUseLegacyButton";

const REVEAL_CLASS =
  "flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-caption text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg";
const REVEAL_ICON_PX = 13;

/**
 * Canvas 打不开时就地报错（损坏、加密、超时、解析不了等）：原因 + 「用系统应用打开」「在文件夹中显示」。
 * 传了 onUseLegacy（还允许回旧编辑器时）才有「切回旧编辑器」。
 */
export function XlsxOpenFailed({
  path,
  error,
  onUseLegacy,
}: {
  path: string;
  error: string;
  onUseLegacy?: () => void;
}) {
  const { t } = useTranslation("editor");
  const { t: tChat } = useTranslation("chat");
  const reveal = () =>
    void revealPath(path).catch((e: unknown) => logger.warn("[xlsx] reveal", path, e));
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="text-body text-warning">
        {t("office.xlsx.parseFailed")}：{error}
      </p>
      <div className="flex items-center gap-2">
        {onUseLegacy ? <XlsxUseLegacyButton onClick={onUseLegacy} /> : null}
        <OfficeOpenExternalButton path={path} label={t("office.xlsx.openSystem")} size="md" />
        <button type="button" className={REVEAL_CLASS} onClick={reveal}>
          <FolderOpen size={REVEAL_ICON_PX} />
          {tChat("tool.revealInFolder")}
        </button>
      </div>
    </div>
  );
}
