import { useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { meConfigErrorText } from "./meConfigErrorText";
import { patchProvider, testProvider } from "./meCoreApi";
import type { MeProvider } from "./meCoreTypes";
import { testFailure, testResultText } from "./meProviderStatus";
import { ME_DOT_TONE, MeStatusDot } from "./MeStatusDot";
import {
  ME_BLOCK,
  ME_BLOCK_TITLE,
  ME_BTN_SECONDARY,
  ME_HINT,
  ME_INPUT,
} from "./model-config/meConfigStyles";

/** 供应商配置里的服务地址；没有（老配置、按预设建的）时为空串。 */
export function providerBaseUrl(provider: MeProvider): string {
  const value = provider.config?.base_url;
  return typeof value === "string" ? value : "";
}

/**
 * 详情里的服务地址（P-016 #1）：改完保存后自动重测一次连接，结果写在下面一行。
 * 语音类型核心不支持测试，只保存。
 */
export function MeProviderUrlField({
  provider,
  canTest,
  onChanged,
}: {
  provider: MeProvider;
  canTest: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation("settings");
  const saved = providerBaseUrl(provider);
  const [value, setValue] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const dirty = value.trim() !== saved;

  const save = async () => {
    setBusy(true);
    setNote(null);
    try {
      await patchProvider(provider.id, { config: { base_url: value.trim() } });
      onChanged();
      if (!canTest) {
        setNote({ ok: true, text: t("meCore.form.saved") });
        return;
      }
      const result = await testProvider(provider.id).catch(testFailure);
      setNote({ ok: result.ok, text: testResultText(t, result) });
      onChanged();
    } catch (reason) {
      logger.warn("[me-core] save base_url failed", { provider: provider.id, error: reason });
      setNote({ ok: false, text: meConfigErrorText(t, reason) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={ME_BLOCK}>
      <label className={ME_BLOCK_TITLE} htmlFor={`me-base-url-${provider.id}`}>
        {t("meCore.detail.baseUrl")}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={`me-base-url-${provider.id}`}
          className={ME_INPUT}
          value={value}
          placeholder={provider.effective_origin ?? ""}
          onChange={(e) => setValue(e.target.value)}
          spellCheck={false}
          autoComplete="off"
          data-testid="me-provider-base-url"
        />
        <button
          type="button"
          className={ME_BTN_SECONDARY}
          disabled={busy || !dirty || !value.trim()}
          onClick={() => void save()}
        >
          {t(canTest ? "meCore.detail.saveUrlAndTest" : "meCore.detail.saveUrl")}
        </button>
      </div>
      {note ? (
        note.ok ? (
          <p className={ME_HINT} role="status">
            {note.text}
          </p>
        ) : (
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
            {note.text}
          </MeStatusDot>
        )
      ) : null}
    </div>
  );
}
