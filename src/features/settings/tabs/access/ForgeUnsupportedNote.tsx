import { useTranslation } from "react-i18next";
import type { ForgePlatform } from "../../../../generated/commands";
import { forgeUnsupportedNoteKey } from "./forgeUnsupported";

/** 账号行和添加表单里的一行灰字：这个平台的账号目前不能用于哪些功能。全部支持时不渲染。 */
export function ForgeUnsupportedNote({ platform }: { platform: ForgePlatform }) {
  const { t } = useTranslation("settings");
  const key = forgeUnsupportedNoteKey(platform);
  if (!key) return null;
  return (
    <div data-testid="forge-unsupported-note" className="text-caption text-fg-subtle">
      {t(key)}
    </div>
  );
}
