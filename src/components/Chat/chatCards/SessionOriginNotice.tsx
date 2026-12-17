import { useTranslation } from "react-i18next";
import { openExternal } from "../../../platform/shell";
import { parseSessionOrigin, SESSION_ORIGIN_TOOL_NAMES, type SessionOrigin } from "./sessionOrigin";

/**
 * 「外部任务会话发起」标注：只在 Skill 安装卡、CLI / MCP 安装审批卡上出现，其余工具或宿主判定
 * 不是外部时不渲染。标题与链接都是宿主给的，按纯文本渲染（React 自动转义）；链接已在
 * `parseSessionOrigin` 里限定为 http / https，点击交给系统浏览器打开。
 */
export function SessionOriginNotice({
  toolName,
  toolInput,
}: {
  toolName: string;
  toolInput: Record<string, unknown>;
}) {
  const origin = SESSION_ORIGIN_TOOL_NAMES.has(toolName) ? parseSessionOrigin(toolInput) : null;
  return <SessionOriginBanner origin={origin} />;
}

/** 已解析好的标注（安装审批卡在载荷解析时就取出了 `session_origin`）；`null` 不渲染。 */
export function SessionOriginBanner({ origin }: { origin: SessionOrigin | null }) {
  const { t } = useTranslation("chat");
  if (!origin) return null;
  const { issueTitle, issueLink } = origin;
  return (
    <div
      className="px-4 pb-1 text-micro text-fg-secondary"
      data-testid="session-origin-notice"
      role="note"
    >
      <span className="font-medium">{t("permission.sessionOrigin.external")}</span>
      {issueTitle && (
        <>
          {" · "}
          {t("permission.sessionOrigin.issue")}{" "}
          {issueLink ? (
            <button
              type="button"
              title={issueLink}
              onClick={() => void openExternal(issueLink).catch(() => undefined)}
              className="text-fg-secondary underline hover:text-fg"
            >
              {issueTitle}
            </button>
          ) : (
            <span>{issueTitle}</span>
          )}
        </>
      )}
    </div>
  );
}
