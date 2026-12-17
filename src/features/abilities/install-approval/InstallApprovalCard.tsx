import { useTranslation } from "react-i18next";
import { Info, KeyRound, PackagePlus } from "../../../shared/ui/icons";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { SessionOriginBanner } from "../../../components/Chat/chatCards/SessionOriginNotice";
import {
  DecisionCard,
  useApprovalDeadlineChip,
  type ApprovalTiming,
} from "../../chat/decision-card";
import {
  CHAT_BLOCK_ICON_SIZE,
  CHAT_BUTTON_GHOST_CLASS,
  CHAT_BUTTON_PRIMARY_CLASS,
  CHAT_CODE_TAG_CLASS,
} from "../../chat/surface/chatSurfaceStyles";
import {
  COMMAND_DANGER_RISKS,
  I18N_AFTER_HINT,
  I18N_APPROVE_ONCE,
  I18N_DENY,
  I18N_RISK_PREFIX,
  I18N_RISK_UNKNOWN,
  I18N_SOURCE_PREFIX,
  I18N_TITLE_PREFIX,
  INSTALL_APPROVAL_SCOPE,
  INSTALL_CARD_ICON_SIZE,
  INSTALL_TAG_WRAP_CLASS,
  KNOWN_RISKS,
  TEST_ID_CARD,
  TEST_ID_COMMAND,
  TEST_ID_ITEM,
  TEST_ID_RISK,
} from "./constants";
import type { InstallApprovalItem, InstallApprovalPayload } from "./installApprovalPayload";
import { detectSecretLike } from "./secretHint";
import { I18N_SECRET_HINT, SECRET_ARG_CLASS, TEST_ID_SECRET_HINT } from "./secretHintConstants";
import { toVisibleText } from "./visibleText";

const ROW_CLASS = "flex flex-wrap items-center gap-1.5 text-caption text-fg-subtle";
const COMMAND_DANGER_CLASS = "font-medium text-danger";
// 只加在本卡的 tag 上，不动全局 CHAT_CODE_TAG_CLASS：外层 overflow-hidden 会截掉不换行的长参数。
const TAG_CLASS = `${CHAT_CODE_TAG_CLASS} ${INSTALL_TAG_WRAP_CLASS}`;

export type InstallApprovalScope = typeof INSTALL_APPROVAL_SCOPE;

function riskLabelKey(code: string): string {
  return (KNOWN_RISKS as readonly string[]).includes(code)
    ? `${I18N_RISK_PREFIX}${code}`
    : I18N_RISK_UNKNOWN;
}

/** 一个安装条目；结局行展开的内容（`InstallApprovedDetail`）原样复用。 */
export function InstallItem({ item }: { item: InstallApprovalItem }) {
  const { t } = useTranslation("chat");
  const dangerous = item.risk.some((code) => COMMAND_DANGER_RISKS.has(code));
  const secretArgs = new Set(detectSecretLike(item.args).map((hit) => hit.index));
  return (
    <div className="grid gap-1" data-testid={TEST_ID_ITEM}>
      <div className={ROW_CLASS}>
        <span className="font-medium text-fg-secondary">{toVisibleText(item.name)}</span>
        <span>{t(`${I18N_SOURCE_PREFIX}${item.source}`)}</span>
      </div>
      <div className={ROW_CLASS}>
        <span>{t("abilityInstall.command")}</span>
        <span
          data-testid={TEST_ID_COMMAND}
          data-danger={dangerous}
          className={`${TAG_CLASS} ${dangerous ? COMMAND_DANGER_CLASS : ""}`}
        >
          {toVisibleText(item.command)}
        </span>
        {item.args.map((arg, index) => (
          <span
            key={`${index}:${arg}`}
            data-secret={secretArgs.has(index)}
            className={`${TAG_CLASS} ${secretArgs.has(index) ? SECRET_ARG_CLASS : ""}`}
          >
            {toVisibleText(arg)}
          </span>
        ))}
      </div>
      {item.envNames.length > 0 && (
        <div className={ROW_CLASS}>
          <span>{t("abilityInstall.envNames")}</span>
          {item.envNames.map((name) => (
            <span key={name} className={TAG_CLASS}>
              {toVisibleText(name)}
            </span>
          ))}
        </div>
      )}
      {item.risk.map((code) => (
        <p key={code} data-testid={TEST_ID_RISK} className="text-caption text-danger">
          {t(riskLabelKey(code), { code })}
        </p>
      ))}
    </div>
  );
}

/**
 * 对话内的安装审批卡（mcp_install / cli_install 共用，结构文档 §2.1）。只有「批准一次」和
 * 「拒绝」：不进「本次始终允许」也不进「本轮全部允许」，作用域始终是 once。env 只显示变量名。
 */
export function InstallApprovalCard({
  payload,
  timing,
  onApprove,
}: {
  payload: InstallApprovalPayload;
  /** 限时：剩余秒数（不限时为 null）与「此类不限时」开关的类别。 */
  timing: ApprovalTiming;
  onApprove: (approved: boolean, scope: InstallApprovalScope) => void;
}) {
  const { t } = useTranslation("chat");
  const chip = useApprovalDeadlineChip(timing);
  const afterHint = I18N_AFTER_HINT[payload.subject];
  // Q282：只提示，不拦截、不改审批结果。
  const hasSecret = payload.items.some((item) => detectSecretLike(item.args).length > 0);
  return (
    <DecisionCard
      testId={TEST_ID_CARD}
      icon={<PackagePlus size={CHAT_BLOCK_ICON_SIZE} />}
      title={t(`${I18N_TITLE_PREFIX}${payload.subject}`)}
      summary={t("abilityInstall.count", { total: payload.items.length })}
      status="waiting"
      deadline={chip}
      timeoutCategory={timing.category}
      actions={
        <>
          <button
            type="button"
            onClick={() => onApprove(true, INSTALL_APPROVAL_SCOPE)}
            className={CHAT_BUTTON_PRIMARY_CLASS}
          >
            {t(I18N_APPROVE_ONCE)}
          </button>
          <button
            type="button"
            onClick={() => onApprove(false, INSTALL_APPROVAL_SCOPE)}
            className={CHAT_BUTTON_GHOST_CLASS}
          >
            {t(I18N_DENY)}
          </button>
        </>
      }
    >
      <SessionOriginBanner origin={payload.sessionOrigin} />
      <div className="grid gap-3 px-4 py-2">
        {payload.items.map((item) => (
          <InstallItem key={item.name} item={item} />
        ))}
        {hasSecret && (
          <InlineAlert
            tone="danger"
            icon={<KeyRound size={INSTALL_CARD_ICON_SIZE} />}
            data-testid={TEST_ID_SECRET_HINT}
          >
            {t(I18N_SECRET_HINT)}
          </InlineAlert>
        )}
        {afterHint && (
          <InlineAlert tone="info" icon={<Info size={INSTALL_CARD_ICON_SIZE} />}>
            {t(afterHint)}
          </InlineAlert>
        )}
      </div>
    </DecisionCard>
  );
}
