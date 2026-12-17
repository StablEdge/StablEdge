/**
 * 一个平台的绑定：选仓库 / 空间（可从平台列出）、工作项类型（平台有这个选项时，按所选空间列出）
 * 与「开发调试凭证」开关（宿主平台信息的 `tokenOption` 声明）、校验连接、启用开关。列不出来时仍可手填。
 * 校验只显示成功或失败与缺的权限；保存带读到的版本号，被别处改过时提示重读。
 */
import { useState } from "react";
import { Loader2 } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type {
  IssueSyncPlatformInfo,
  IssueSyncTargetOption,
  IssueSyncVerifyResult,
} from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { Switch } from "../../../shared/ui/Switch";
import { ISSUE_I18N_NS } from "../constants";
import { ISSUE_SYNC_I18N_PREFIX as P, ISSUE_SYNC_OPTION_WORK_ITEM_TYPE } from "./constants";
import { ISSUE_SYNC_LINK_BUTTON_CLASS as BTN, IssueSyncPickField } from "./IssueSyncPickField";
import {
  canEnable,
  initialOptions,
  isDevToken,
  syncCodeKey,
  syncErrorKey,
  tokenOptions,
  withTokenOption,
} from "./issueSyncLogic";
import { useIssueSyncStore } from "./issueSyncStore";

function VerifyOutcome({ result }: { result: IssueSyncVerifyResult }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (result.ok) {
    return <InlineAlert tone="success">{t(`${P}.verify.ok`)}</InlineAlert>;
  }
  return (
    <InlineAlert tone="danger">
      <span data-testid="issue-sync-verify-failed">
        {t(syncCodeKey(result.errorCode))}
        {result.missingPermissions.length > 0 ? (
          <span className="ml-1">
            {t(`${P}.verify.missing`)}
            <code className="ml-1">{result.missingPermissions.join(", ")}</code>
          </span>
        ) : null}
      </span>
    </InlineAlert>
  );
}

export function IssueSyncBindingForm({ info }: { info: IssueSyncPlatformInfo }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const [target, setTarget] = useState(info.binding?.target ?? "");
  const [options, setOptions] = useState(() => initialOptions(info));
  const [choices, setChoices] = useState<IssueSyncTargetOption[] | null>(null);
  const [types, setTypes] = useState<IssueSyncTargetOption[] | null>(null);
  const [devToken, setDevToken] = useState(() => isDevToken(info));
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<IssueSyncVerifyResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const enabled = info.binding?.enabled ?? false;
  const tokenOption = info.tokenOption;
  const store = useIssueSyncStore.getState;
  /** 校验 / 保存用的选项：只有声明了开发调试凭证的平台带凭证类型。 */
  const effectiveOptions = () => withTokenOption(options, tokenOption, devToken);

  const run = async (step: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await step();
    } catch (e: unknown) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setVerifying(true);
    setVerified(null);
    try {
      setVerified(await store().verify(info.platform, target.trim(), effectiveOptions()));
    } catch (e: unknown) {
      setError(e);
    } finally {
      setVerifying(false);
    }
  };

  const save = (nextEnabled: boolean) =>
    run(() =>
      store().saveBinding({
        platform: info.platform,
        target,
        options: effectiveOptions(),
        enabled: nextEnabled,
      }),
    );

  const loadTargets = () =>
    run(async () =>
      setChoices(await store().targets(info.platform, tokenOptions(tokenOption, devToken))),
    );

  const loadTypes = () =>
    run(async () =>
      setTypes(
        await store().workItemTypes(info.platform, target, tokenOptions(tokenOption, devToken)),
      ),
    );

  const changeTarget = (next: string) => {
    setTarget(next);
    // 类型列表属于上一个空间，换了空间要重列；已填的类型 key 保留。
    setTypes(null);
  };

  const changeDevToken = (next: boolean) => {
    setDevToken(next);
    // 换了凭证类型，可见的空间与类型可能不同。
    setChoices(null);
    setTypes(null);
  };

  return (
    <div data-testid={`issue-sync-binding-${info.platform}`} className="space-y-2">
      {tokenOption ? (
        <label className="flex items-center justify-between gap-2 text-caption text-fg-secondary">
          <span>
            {t(`${P}.devToken.label`)}
            <span className="block text-fg-subtle">{t(`${P}.devToken.hint`)}</span>
          </span>
          <Switch
            checked={devToken}
            disabled={busy}
            onChange={changeDevToken}
            ariaLabel={t(`${P}.devToken.label`)}
          />
        </label>
      ) : null}
      <IssueSyncPickField
        testId={`issue-sync-target-${info.platform}`}
        label={t(`${P}.target.${info.platform}`)}
        value={target}
        onChange={changeTarget}
        choices={choices}
        placeholder={t(`${P}.targetPlaceholder.${info.platform}`)}
        onLoad={() => void loadTargets()}
        loadLabel={t(`${P}.target.load`)}
        emptyHint={t(`${P}.target.empty`)}
        busy={busy}
      />
      <p
        data-testid={`issue-sync-single-target-${info.platform}`}
        className="text-caption text-fg-subtle"
      >
        {t(`${P}.target.singleTarget`)}
      </p>
      {Object.keys(options).map((key) => {
        const typed = key === ISSUE_SYNC_OPTION_WORK_ITEM_TYPE;
        return (
          <IssueSyncPickField
            key={key}
            testId={`issue-sync-option-${info.platform}-${key}`}
            label={t(`${P}.option.${key}`)}
            value={options[key] ?? ""}
            onChange={(next) => setOptions((prev) => ({ ...prev, [key]: next }))}
            choices={typed ? types : null}
            onLoad={typed ? () => void loadTypes() : undefined}
            loadLabel={t(`${P}.workItemType.load`)}
            emptyHint={t(`${P}.workItemType.empty`)}
            busy={busy || (typed && target.trim().length === 0)}
          />
        );
      })}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          data-testid={`issue-sync-verify-${info.platform}`}
          className={BTN}
          disabled={verifying}
          onClick={() => void verify()}
        >
          {verifying ? <Loader2 size={12} className="mr-1 inline animate-spin" /> : null}
          {t(`${P}.verify.action`)}
        </button>
        <label className="flex items-center gap-2 text-caption text-fg-secondary">
          {t(`${P}.enabled`)}
          <Switch
            checked={enabled}
            disabled={busy || (!enabled && !canEnable(info, target, options))}
            onChange={(next) => void save(next)}
            ariaLabel={t(`${P}.enabled`)}
          />
        </label>
      </div>
      {verified ? <VerifyOutcome result={verified} /> : null}
      {error !== null ? <InlineAlert tone="danger">{t(syncErrorKey(error))}</InlineAlert> : null}
    </div>
  );
}
