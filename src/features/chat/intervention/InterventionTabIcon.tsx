import { useTranslation } from "react-i18next";
import { KeyRound, LoaderCircle, MessageCircleQuestion } from "../../../shared/ui/icons";
import { getToolDisplay } from "../../../components/Chat/chatCards/toolDisplay";
import {
  INTERVENTION_KIND,
  INTERVENTION_TITLE_KEYS,
  type PendingIntervention,
} from "./pendingIntervention";

const TAB_ICON_SIZE = 13;
const BADGE_ICON_SIZE = 9;

/** 与对应卡片头部同一个图标：提问 / 账号密钥 / 工具审批（复用工具卡图标）。 */
function CardIcon({ intervention }: { intervention: PendingIntervention }) {
  if (intervention.kind === INTERVENTION_KIND.QUESTION) {
    return <MessageCircleQuestion size={TAB_ICON_SIZE} />;
  }
  if (intervention.kind === INTERVENTION_KIND.SECRET) return <KeyRound size={TAB_ICON_SIZE} />;
  return <>{getToolDisplay(intervention.toolName ?? "", TAB_ICON_SIZE).icon}</>;
}

/**
 * 需要用户介入的对话标签图标：卡片图标 + 右上角旋转的红色角标。
 * 优先级高于"运行中"转圈——图在等人，不是在跑。
 */
export function InterventionTabIcon({ intervention }: { intervention: PendingIntervention }) {
  const { t } = useTranslation("chat");
  return (
    <span
      data-testid="conversation-tab-intervention"
      data-kind={intervention.kind}
      title={t(INTERVENTION_TITLE_KEYS[intervention.kind])}
      className="relative inline-flex shrink-0 items-center text-fg-secondary"
    >
      <CardIcon intervention={intervention} />
      <span
        aria-hidden="true"
        className="absolute -right-1.5 -top-1.5 inline-flex rounded-full bg-surface"
      >
        <LoaderCircle size={BADGE_ICON_SIZE} strokeWidth={3} className="animate-spin text-danger" />
      </span>
    </span>
  );
}
