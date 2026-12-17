import { useTranslation } from "react-i18next";
import type { IssueLink } from "../../generated/commands";
import { openExternal } from "../../platform/shell";
import { openMessagePanelAt } from "../messages/panel-focus/messagePanelFocusStore";
import { PeerThreadLink } from "../peer-inbox/PeerThreadLink";
import { messageConversationIdOf } from "./colleague/shareLink";
import { ISSUE_I18N_NS } from "./constants";
import { isWebLink } from "./intake/intakeLogic";

const LINK_BUTTON_CLASS = "min-w-0 truncate text-info hover:underline";

/** 关联怎么打开：对话跳对话、https 用系统浏览器、消息中心会话定位到那一行，其余只显示。 */
type IssueLinkTarget = "thread" | "web" | "message" | "text";

function issueLinkTarget(link: Pick<IssueLink, "kind" | "value" | "deleted">): IssueLinkTarget {
  if (link.deleted) return "text";
  if (link.kind === "thread") return "thread";
  if (isWebLink(link.value)) return "web";
  if (messageConversationIdOf(link.value)) return "message";
  return "text";
}

/** 一条关联：类型名 + 可点的目标（任务详情与新建任务共用）。 */
export function IssueLinkItem({ link }: { link: IssueLink }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const target = issueLinkTarget(link);
  return (
    <li className="flex min-w-0 items-center gap-1 break-all" data-testid="issue-link">
      <span className="shrink-0">{t(`issues.link.${link.kind}`)} ·</span>
      {target === "thread" && <PeerThreadLink threadId={link.value} />}
      {target === "web" && (
        <button
          type="button"
          className={LINK_BUTTON_CLASS}
          title={link.value}
          onClick={() => void openExternal(link.value).catch(() => undefined)}
        >
          {link.value}
        </button>
      )}
      {target === "message" && (
        <button
          type="button"
          className={LINK_BUTTON_CLASS}
          onClick={() =>
            openMessagePanelAt({
              conversationId: messageConversationIdOf(link.value) ?? link.value,
            })
          }
        >
          {t("issues.link.openInMessages")}
        </button>
      )}
      {target === "text" && <span className="min-w-0 break-all">{link.value}</span>}
      {link.deleted && <span className="shrink-0">({t("issues.detail.linkDeleted")})</span>}
    </li>
  );
}
