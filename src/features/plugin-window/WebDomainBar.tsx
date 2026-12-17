import { ShieldAlert } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { splitWebHost } from "./webDomain";

/**
 * 宿主网页窗口域名条（预留，方案 B：C2 合并后作为宿主子 webview 接入）。
 * 数据来自宿主事件 `plugin_window_web_navigated`：只有主机，没有路径与查询。
 * 0.4.5 由原生标题栏承担同样提示（`插件名 · 注册域（完整主机）`）。
 */
export interface WebDomainBarProps {
  pluginName: string;
  /** 当前页面完整主机（可带端口）。 */
  host: string;
  /** 最近一次被拦截目标的主机；没有拦截时省略。 */
  blockedHost?: string;
}

export function WebDomainBar({ pluginName, host, blockedHost }: WebDomainBarProps) {
  const { t } = useTranslation("kb");
  const parts = splitWebHost(host);
  const blocked = blockedHost ? splitWebHost(blockedHost).registrable : null;
  return (
    <div
      role="status"
      aria-label={t("plugins.window.web.domainBar.label")}
      className="flex h-8 items-center gap-2 border-b border-chat-divider px-3 text-caption"
    >
      <span className="truncate text-fg-muted">{pluginName}</span>
      <span className="truncate" data-testid="web-domain-host">
        <span className="text-fg-subtle">{parts.prefix}</span>
        <strong className="font-semibold text-fg" data-testid="web-domain-registrable">
          {parts.registrable}
        </strong>
        <span className="text-fg-subtle">{parts.port}</span>
      </span>
      {blocked && (
        <span role="alert" className="ml-auto flex shrink-0 items-center gap-1 text-warning">
          <ShieldAlert size={14} />
          {t("plugins.window.web.domainBar.blocked", { domain: blocked })}
        </span>
      )}
    </div>
  );
}
