/** 多地址推送的逐个结果（§6.2）：地址已由宿主脱敏。 */
import { CheckCircle2, XCircle } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { GitPushResponse } from "../../generated/commands";

export function PushResultList({ result }: { result: GitPushResponse }) {
  const { t } = useTranslation("workspace");
  return (
    <ul
      data-testid="git-push-results"
      className="space-y-1 rounded-lg border border-line px-2 py-1.5"
    >
      {result.results.map((item) => (
        <li key={item.url} className="flex items-start gap-2 text-caption">
          {item.ok ? (
            <CheckCircle2 size={12} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
          ) : (
            <XCircle size={12} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
          )}
          <span className="min-w-0 flex-1">
            <span className="block truncate text-fg-secondary" title={item.url}>
              {item.url}
            </span>
            <span className={item.ok ? "text-fg-subtle" : "text-danger"}>
              {t(`gitActions.push.status.${item.status}`)}
              {!item.ok && item.message ? ` · ${item.message}` : ""}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
