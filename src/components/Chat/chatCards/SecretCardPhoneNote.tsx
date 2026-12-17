import { Smartphone } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { isAnsweredOnPhone } from "../../../entities/chat/secretInputKinds";
import { CHAT_BUTTON_ICON_SIZE } from "../../../features/chat/surface/chatSurfaceStyles";

/**
 * 密钥类卡片在手机上的状态（docs/手机随行配对方案.md §6.22）：手机正在填写时提示桌面稍后再试；
 * 在手机上填写过的卡标「已在手机上填写」（删除 / 授权卡标「已在手机上确认」）。
 */
export function SecretCardPhoneNote({
  answer,
  phoneBusy,
  confirm = false,
}: {
  answer?: string;
  phoneBusy: boolean;
  /** 删除 / 授权卡：手机上做的是确认，不是填写。 */
  confirm?: boolean;
}) {
  const { t } = useTranslation("chat");
  const onPhone = isAnsweredOnPhone(answer);
  if (!onPhone && !phoneBusy) return null;
  const key = !onPhone
    ? "question.secretInput.phoneBusy"
    : confirm
      ? "question.secretInput.confirmedOnPhone"
      : "question.secretInput.filledOnPhone";
  return (
    <p
      className="flex items-start gap-1.5 text-caption text-fg-muted"
      data-testid="secret-card-phone-note"
    >
      <Smartphone size={CHAT_BUTTON_ICON_SIZE} className="mt-0.5 shrink-0" />
      <span>{t(key)}</span>
    </p>
  );
}
