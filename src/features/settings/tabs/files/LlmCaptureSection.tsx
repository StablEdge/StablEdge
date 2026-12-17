import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollText } from "../../../../shared/ui/icons";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import { CMD } from "../../../../platform/commands";
import { invokeCmd } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { SettingsActionButton, SettingsControlRow, SettingsSection } from "../../ui/SettingsRows";
import { fetchLlmCapture, setLlmCapture, type LlmCaptureState } from "./llmCapture";

/**
 * 「记录模型请求」：一个按钮开始 / 停止记录，用来逐轮比对发给模型的请求和缓存命中。
 * 记录写在应用日志目录下，内容含对话原文，所以默认关闭、重启即关。
 *
 * L12：操作行下方常驻一条风险说明（明文落盘），再单列一行「记录目录」：显示实际路径，
 * 「打开目录」走现有的 `fs_open_path`。目录要开始记录后才会创建，打不开时就地说明。
 */
export function LlmCaptureSection() {
  const { t } = useTranslation("settings");
  const [state, setState] = useState<LlmCaptureState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openDirFailed, setOpenDirFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLlmCapture()
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        logger.warn("[settings] 读取模型请求记录状态失败", cause);
        setError(t("files.capture.failed", { error: String(cause) }));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const toggle = async () => {
    if (!state) return;
    setBusy(true);
    setError(null);
    try {
      setState(await setLlmCapture(!state.enabled));
    } catch (cause) {
      logger.warn("[settings] 切换模型请求记录失败", cause);
      setError(t("files.capture.failed", { error: String(cause) }));
    } finally {
      setBusy(false);
    }
  };

  const openDirectory = async () => {
    if (!state) return;
    setOpenDirFailed(false);
    try {
      await invokeCmd(CMD.FS_OPEN_PATH, { path: state.directory });
    } catch (cause) {
      logger.warn("[settings] 打开模型请求记录目录失败", cause);
      setOpenDirFailed(true);
    }
  };

  const enabled = state?.enabled ?? false;
  const locked = state?.env_forced ?? false;
  const description = state
    ? t(enabled ? "files.capture.recording" : "files.capture.idle")
    : t("files.capture.loading");

  return (
    <SettingsSection
      title={t("files.capture.title")}
      icon={<ScrollText size={16} />}
      description={t("files.capture.description")}
    >
      {/* 12-01：行标题「请求记录」和小节标题重复，改为直接显示记录状态。明文落盘的警告按 L12 仍常驻。 */}
      <SettingsControlRow
        title={description}
        hint={locked ? t("files.capture.envForced") : undefined}
      >
        <SettingsActionButton onClick={() => void toggle()} disabled={!state || busy || locked}>
          {busy ? <RingSpinner size={14} /> : null}
          {t(enabled ? "files.capture.stop" : "files.capture.start")}
        </SettingsActionButton>
      </SettingsControlRow>
      <InlineAlert tone="warning" className="mx-4 my-2">
        {t("files.capture.warning")}
      </InlineAlert>
      {state ? (
        <SettingsControlRow
          title={t("files.capture.dirTitle")}
          description={<span className="break-all font-mono">{state.directory}</span>}
          hint={openDirFailed ? t("files.capture.openDirFailed") : undefined}
        >
          <SettingsActionButton onClick={() => void openDirectory()}>
            {t("files.capture.openDir")}
          </SettingsActionButton>
        </SettingsControlRow>
      ) : null}
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
    </SettingsSection>
  );
}
