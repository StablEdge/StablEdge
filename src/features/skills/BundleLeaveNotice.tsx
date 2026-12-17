import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import type { LeavingBundle } from "./skillBundles";
import { isManualBundle } from "./skillBundles";

interface BundleLeaveNoticeProps {
  leaving: readonly LeavingBundle[];
}

/**
 * 「一个 Skill 只属于一个合集」：并入 / 移出时写清哪些 Skill 离开哪个原合集；
 * 原合集是安装生成的要额外说明（之后整组卸载不再包含它们），原合集变空会被移除。
 */
export function BundleLeaveNotice({ leaving }: BundleLeaveNoticeProps) {
  const { t } = useTranslation("skills");
  if (leaving.length === 0) return null;
  return (
    <InlineAlert tone="warning" className="rounded-xl" data-testid="bundle-leave-notice">
      <ul className="space-y-1 text-caption">
        {leaving.map(({ bundle, count, emptied }) => (
          <li key={bundle.bundleId}>
            {t("bundle.leave.notice", { count, name: bundle.name })}
            {!isManualBundle(bundle) && ` ${t("bundle.leave.installed")}`}
            {emptied && ` ${t("bundle.leave.emptied")}`}
          </li>
        ))}
      </ul>
    </InlineAlert>
  );
}
