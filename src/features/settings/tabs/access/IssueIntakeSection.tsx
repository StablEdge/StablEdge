/**
 * 设置页「外部任务准入」（41-3）：模式、白名单、bot 名单、GitHub 来源；飞书是否只给团队版跟随
 * `FEISHU_TEAM_ONLY`（Q160），团队指派只给团队版。
 *
 * GitHub 凭据不在这里填：只用「代码托管账号」里的 github.com 账号（旧的任务同步令牌已在
 * 29c3027e5 停用）。这里按宿主算出的实际来源显示「使用哪份、以谁的身份」并提供校验；飞书用远端控制
 * 里的飞书账号，这里不收凭据。准入只在本机运行时进行，关机期间的消息在下次启动时补拉。
 *
 * Q300：表单有没保存的修改时，宿主重读的设置（如校验通过后记下 login）不覆盖表单。
 * Q301：GitHub 来源开着保存后，宿主说没有可用的 GitHub 凭据（`none`）时提示去连接代码托管账号
 * （接单回执发不出去），不挡保存；读不准（`unknown`）时不提示。
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { IntakeMode, IntakeSettings } from "../../../../generated/commands";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import {
  FEISHU_TEAM_ONLY,
  INTAKE_MODES,
  INTAKE_SETTINGS_I18N_NS,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";
import { useIntakeStore } from "../../../issues/intake/intakeStore";
import { issueErrorDetail } from "../../../issues/issueLogic";
import {
  SettingsActionButton,
  SettingsInfoRow,
  SettingsSection,
  SettingsSelectRow,
  SettingsStatusLine,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { SettingsDescMore } from "../../ui/SettingsLearnMore";
import { IntakeForgeHint } from "./IntakeForgeHint";
import { intakeCredentialLabel, intakeCredentialMissing } from "./intakeCredential";
import { IntakeGithubAccountRow } from "./IntakeGithubAccountRow";
import { IntakeJudgeModelRow } from "./IntakeJudgeModelRow";
import { IssueIntakeCheck } from "./IssueIntakeCheck";
import { IssueIntakeFeishu } from "./IssueIntakeFeishu";
import { IssueIntakeListField } from "./IssueIntakeListField";
import { IssueIntakeRepoAccess } from "./IssueIntakeRepoAccess";
import {
  draftFromSettings,
  isDraftDirty,
  settingsFromDraft,
  type IntakeDraft,
} from "./issueIntakeDraft";

const P = INTAKE_SETTINGS_I18N_PREFIX;

export function IssueIntakeSection() {
  const { t } = useTranslation(INTAKE_SETTINGS_I18N_NS);
  const view = useIntakeStore((state) => state.view);
  const [draft, setDraft] = useState<IntakeDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** 保存时 GitHub 来源开着：此后按宿主算出的凭据来源决定要不要提示（Q301）。 */
  const [forgeWatch, setForgeWatch] = useState(false);
  /** 当前表单是从哪份已保存的设置来的。 */
  const baseRef = useRef<IntakeSettings | null>(null);

  useEffect(() => {
    void useIntakeStore
      .getState()
      .loadSettings()
      .catch((e: unknown) => setError(e));
  }, []);
  useEffect(() => {
    if (!view) return;
    const base = baseRef.current;
    baseRef.current = view.settings;
    // 表单相对原来的设置改过、且和新设置也不同：保留没保存的修改（Q300）。
    setDraft((current) =>
      current && base && isDraftDirty(current, base) && isDraftDirty(current, view.settings)
        ? current
        : draftFromSettings(view.settings),
    );
  }, [view]);

  if (!view || !draft) {
    return (
      <SettingsSection>
        <div className="px-4 py-3.5 text-caption text-fg-subtle">
          {error !== null ? t(`${P}.loadFailed`) : t(`${P}.loading`)}
        </div>
      </SettingsSection>
    );
  }

  const dirty = isDraftDirty(draft, view.settings);
  const credential = view.githubWritebackCredential;
  const credentialLabel = intakeCredentialLabel(credential);
  const credentialMissing = intakeCredentialMissing(credential);
  const patch = (next: Partial<IntakeDraft>) => {
    setSaved(null);
    setDraft({ ...draft, ...next });
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await useIntakeStore.getState().saveSettings(settingsFromDraft(draft, view.settings));
      // 宿主可能改写了部分字段（个人版关掉团队指派）：保存后表单以宿主回来的为准。
      const savedView = useIntakeStore.getState().view;
      if (savedView) setDraft(draftFromSettings(savedView.settings));
      setSaved(t(`${P}.saved`));
      setForgeWatch(draft.githubEnabled);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    // 页名已是「派任务进来」，不挂同名小节标题；「只在本机运行时接收」不再常驻成提示框，
    // 收进页说明的「了解更多」（12-01）。
    <SettingsSection
      description={
        <SettingsDescMore
          text={t(`${P}.desc`)}
          title={t(`${P}.title`)}
          detail={t(`${P}.offlineNotice`)}
        />
      }
    >
      <SettingsSelectRow<IntakeMode>
        title={t(`${P}.mode`)}
        description={t(`${P}.modeDesc`)}
        value={draft.mode}
        options={INTAKE_MODES.map((mode) => ({ value: mode, label: t(`${P}.modes.${mode}`) }))}
        onChange={(mode) => patch({ mode })}
      />
      <IntakeJudgeModelRow
        value={draft.judgeModelKey}
        onChange={(judgeModelKey) => patch({ judgeModelKey })}
      />
      <IssueIntakeListField
        label={t(`${P}.allowlist`)}
        hint={
          <SettingsDescMore
            text={t(`${P}.allowlistHint`)}
            title={t(`${P}.allowlist`)}
            detail={t(`${P}.allowlistHintDetail`)}
          />
        }
        placeholder={t(`${P}.allowlistPlaceholder`)}
        value={draft.allowlist}
        onChange={(allowlist) => patch({ allowlist })}
      />
      <IssueIntakeListField
        label={t(`${P}.bots`)}
        hint={t(`${P}.botsHint`)}
        value={draft.bots}
        onChange={(bots) => patch({ bots })}
      />
      <SettingsToggleRow
        title={t(`${P}.github`)}
        description={
          <SettingsDescMore
            text={t(`${P}.githubDesc`)}
            title={t(`${P}.github`)}
            detail={t(`${P}.githubDescDetail`)}
          />
        }
        checked={draft.githubEnabled}
        onChange={(githubEnabled) => patch({ githubEnabled })}
      />
      <IssueIntakeListField
        label={t(`${P}.repos`)}
        hint={t(`${P}.reposHint`)}
        value={draft.repos}
        onChange={(repos) => patch({ repos })}
      />
      <IssueIntakeRepoAccess
        repos={draft.repos}
        value={draft.repoAccess}
        onChange={(repoAccess) => patch({ repoAccess })}
      />
      <SettingsInfoRow
        label={t(`${P}.githubCredential`)}
        value={t(credentialLabel.key, credentialLabel.params)}
      />
      <IntakeGithubAccountRow
        value={draft.githubAccountKey}
        onChange={(githubAccountKey) => patch({ githubAccountKey })}
      />
      {view.settings.github.login && (
        <SettingsInfoRow label={t(`${P}.githubLogin`)} value={view.settings.github.login} />
      )}
      <IssueIntakeCheck source="github" disabled={credentialMissing} dirty={dirty} />
      {view.teamEdition || !FEISHU_TEAM_ONLY ? (
        <IssueIntakeFeishu draft={draft} onPatch={patch} dirty={dirty} />
      ) : (
        <div className="px-4 py-3 text-caption text-fg-muted">{t(`${P}.personalOnlyGithub`)}</div>
      )}
      <div className="space-y-2 px-4 py-3">
        {error !== null && (
          <InlineAlert tone="danger" role="alert">
            {t(`${P}.saveError`, { detail: issueErrorDetail(error) })}
          </InlineAlert>
        )}
        <div className="flex items-center gap-3">
          <SettingsActionButton inline disabled={busy} onClick={() => void save()}>
            {t(`${P}.save`)}
          </SettingsActionButton>
          <SettingsStatusLine message={saved} />
        </div>
        {forgeWatch && credentialMissing && (
          <IntakeForgeHint
            messageKey={`${P}.forgeMissingAfterSave`}
            testId="intake-forge-missing"
          />
        )}
      </div>
    </SettingsSection>
  );
}
