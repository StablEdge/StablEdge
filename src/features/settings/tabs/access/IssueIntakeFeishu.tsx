/**
 * 准入设置里的飞书（远端控制里的飞书账号 + 任务群）与团队指派。飞书个人版与团队版都有
 * （Q160 放开）；团队指派始终只在团队版出现。
 *
 * 飞书派任务经远端控制渠道到达，这里只选用哪个飞书账号，不收任何凭据；账号的新建与凭据
 * 都在一级页「远端控制」里。还没选账号时给出引导。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getChannelConfig } from "../../../../api/channel";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import {
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { SettingsSelectRow, SettingsToggleRow } from "../../ui/SettingsRows";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";
import { IssueIntakeCheck } from "./IssueIntakeCheck";
import { IssueIntakeListField } from "./IssueIntakeListField";
import type { IntakeDraft } from "./issueIntakeDraft";

const P = INTAKE_SETTINGS_I18N_PREFIX;
/** 远端控制里飞书账号的 provider。 */
const LARK_PROVIDER = "lark";
/** 下拉里「未选择」那一项的值。 */
const NO_ACCOUNT = "";

export interface IssueIntakeFeishuProps {
  draft: IntakeDraft;
  onPatch: (next: Partial<IntakeDraft>) => void;
  /** 表单有没保存的修改：校验旁提示先保存（Q300）。 */
  dirty?: boolean;
}

/** 远端控制里的飞书账号 id；读不到配置时为空列表（下拉只剩「未选择」和已存的那一个）。 */
function useLarkAccountIds(): string[] {
  const [ids, setIds] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    getChannelConfig()
      .then((config) => {
        if (!alive) return;
        const accounts = config.accounts ?? [];
        setIds(accounts.filter((a) => a.provider === LARK_PROVIDER).map((a) => a.account_id));
      })
      .catch((error: unknown) => logger.warn("[issue-intake] 读取远端控制账号失败:", error));
    return () => {
      alive = false;
    };
  }, []);
  return ids;
}

export function IssueIntakeFeishu({ draft, onPatch, dirty = false }: IssueIntakeFeishuProps) {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const larkIds = useLarkAccountIds();
  const selected = draft.feishuAccountId.trim();
  const ids = selected && !larkIds.includes(selected) ? [...larkIds, selected] : larkIds;
  const options = [
    { value: NO_ACCOUNT, label: t(`${P}.feishuAccountNone`) },
    ...ids.map((id) => ({ value: id, label: id })),
  ];

  return (
    <>
      <SettingsToggleRow
        title={t(`${P}.feishu`)}
        description={
          <SettingsDescMore
            text={t(`${P}.feishuChannelDesc`)}
            title={t(`${P}.feishu`)}
            detail={t(`${P}.feishuChannelDescDetail`)}
          />
        }
        checked={draft.feishuEnabled}
        onChange={(feishuEnabled) => onPatch({ feishuEnabled })}
      />
      <SettingsSelectRow<string>
        title={t(`${P}.feishuAccount`)}
        value={selected}
        options={options}
        onChange={(feishuAccountId) => onPatch({ feishuAccountId })}
      />
      {!selected && (
        <div className="px-4 py-3" data-testid="intake-feishu-account-guide">
          <InlineAlert tone="info">{t(`${P}.feishuAccountGuide`)}</InlineAlert>
        </div>
      )}
      <IssueIntakeListField
        label={t(`${P}.chatIds`)}
        hint={t(`${P}.chatIdsHint`)}
        value={draft.chatIds}
        onChange={(chatIds) => onPatch({ chatIds })}
      />
      <IssueIntakeCheck source="feishu" disabled={false} dirty={dirty} />
    </>
  );
}
