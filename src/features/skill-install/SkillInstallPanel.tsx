import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Archive, FolderOpen, Link2, X } from "../../shared/ui/icons";
import { pickDirectoryPath, pickFilePath } from "../../platform/dialog";
import {
  getSkillInstallContext,
  previewSkillInstall,
  toSkillInstallError,
  type SkillInstallPreview,
  type SkillInstallPreviewRequest,
  type SkillInstallStructuredError,
  type SkillInstallRuntimeContext,
} from "../../platform/skillInstall";
import { logger } from "../../platform/log";
import { markAbilityInstalled } from "../../stores/abilityHighlightStore";
import { type InstallPhase, SOURCE_TYPE, ZIP_FILTER } from "./skillInstallConstants";
import { urlSourceType } from "./skillInstallModel";
import { commitSelectedCandidates } from "./skillInstallCommit";
import { useSkillInstallSelection } from "./useSkillInstallSelection";
import { SkillInstallBundleOption } from "./SkillInstallBundleOption";
import { PathBlock, SourceButton } from "./SkillInstallParts";
import { SkillInstallLegacySources } from "./SkillInstallLegacySources";
import { SkillInstallProgress } from "./SkillInstallProgress";
import { SkillInstallCandidates } from "./SkillInstallCandidates";
import { SkillInstallFiles } from "./SkillInstallFiles";
import { SkillInstallRisks } from "./SkillInstallRisks";
import { SkillInstallCompleteAlert, SkillInstallErrorAlert } from "./SkillInstallAlerts";

interface SkillInstallPanelProps {
  onClose: () => void;
  /**
   * 外部（能力页顶部的「安装能力」）已经选好并判定为技能压缩包时直接送进来，
   * 面板挂载即进入预览，不再让用户第二次选同一个文件。
   */
  initialZipPath?: string | null;
  /** 已接手投递；调用方据此清空，避免面板重挂载时对同一个包再预览一次。 */
  onInitialZipHandled?: () => void;
  /** 安装成功后通知外层（能力页据此切到「已装载」）。 */
  onInstalled?: () => void;
  /** 已装 Skill 的 name；同名候选标「将更新」（契约 §3 #1）。 */
  installedSkillNames?: ReadonlySet<string>;
}

const NO_INSTALLED_NAMES: ReadonlySet<string> = new Set();

export function SkillInstallPanel({
  onClose,
  initialZipPath = null,
  onInitialZipHandled,
  onInstalled,
  installedSkillNames = NO_INSTALLED_NAMES,
}: SkillInstallPanelProps) {
  const { t } = useTranslation("skills");
  const [phase, setPhase] = useState<InstallPhase>("source");
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<SkillInstallPreview | null>(null);
  const selection = useSkillInstallSelection(preview);
  const { resetFor } = selection;
  const [error, setError] = useState<SkillInstallStructuredError | null>(null);
  const [installedNames, setInstalledNames] = useState<string[]>([]);
  const [installContext, setInstallContext] = useState<SkillInstallRuntimeContext | null>(null);

  useEffect(() => {
    void getSkillInstallContext()
      .then(setInstallContext)
      .catch((cause) => logger.warn("skill install context unavailable", cause));
  }, []);

  const runPreview = useCallback(
    async (request: SkillInstallPreviewRequest) => {
      setPhase("previewing");
      setError(null);
      try {
        const result = await previewSkillInstall(request);
        setPreview(result);
        resetFor(result, request.source);
        setPhase("preview");
      } catch (cause) {
        logger.error("skill install preview failed", cause);
        setError(toSkillInstallError(cause));
        setPhase("source");
      }
    },
    [resetFor],
  );

  const previewedInitialPath = useRef<string | null>(null);

  useEffect(() => {
    if (!initialZipPath || previewedInitialPath.current === initialZipPath) return;
    previewedInitialPath.current = initialZipPath;
    void runPreview({ source: { type: SOURCE_TYPE.localZip, path: initialZipPath } });
    onInitialZipHandled?.();
  }, [initialZipPath, runPreview, onInitialZipHandled]);

  /**
   * 唤起系统对话框，把它自己的失败也摊到界面上。
   *
   * 不接这层的话，dialog 插件抛错（宿主侧原生面板起不来等）只会让按钮"点了没反应"，
   * 用户与日志两头都拿不到线索。取消选择仍然返回 `null`，不算错误。
   */
  const choosePath = async (pick: () => Promise<string | null>) => {
    try {
      return await pick();
    } catch (cause) {
      logger.error("skill install file dialog failed", cause);
      setError(toSkillInstallError(cause));
      return null;
    }
  };

  const chooseDirectory = async (legacy = false) => {
    const path = await choosePath(() =>
      pickDirectoryPath({
        title: t(legacy ? "install.legacyDialogTitle" : "install.directoryDialogTitle"),
      }),
    );
    if (path) {
      await runPreview({
        source: { type: SOURCE_TYPE.localDirectory, path },
      });
    }
  };

  const chooseZip = async () => {
    const path = await choosePath(() =>
      pickFilePath({
        title: t("install.zipDialogTitle"),
        filters: ZIP_FILTER,
      }),
    );
    if (path) await runPreview({ source: { type: SOURCE_TYPE.localZip, path } });
  };

  const previewUrl = async () => {
    const value = url.trim();
    if (value) {
      const type = urlSourceType(value);
      await runPreview({ source: { type, url: value } });
    }
  };

  const commit = async () => {
    if (!preview || !selection.canCommit) return;
    setPhase("installing");
    setError(null);
    try {
      const names = await commitSelectedCandidates(
        preview,
        selection.chosen,
        selection.effectiveBundleName,
      );
      setInstalledNames(names);
      for (const name of names) markAbilityInstalled("skill", name);
      setPhase("complete");
      onInstalled?.();
    } catch (cause) {
      logger.error("skill install commit failed", cause);
      setError(toSkillInstallError(cause));
      setPhase("preview");
    }
  };

  const reset = () => {
    setPhase("source");
    setPreview(null);
    setError(null);
    setInstalledNames([]);
    resetFor(null, null);
  };

  return (
    <section className="space-y-4 rounded-2xl bg-surface-elevated p-4 shadow-sm">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-body font-medium text-fg">{t("install.title")}</h3>
          <p className="mt-1 text-caption text-fg-muted">{t("install.subtitle")}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={t("install.close")}
          className="rounded-md p-1 text-fg-subtle hover:bg-surface-hover hover:text-fg"
        >
          <X size={16} />
        </button>
      </header>

      {phase === "source" && (
        <div className="space-y-3">
          {installContext ? <PathBlock path={installContext.install_root} /> : null}
          <div className="grid gap-2 sm:grid-cols-2">
            <SourceButton
              icon={<FolderOpen size={17} />}
              title={t("install.fromDirectory")}
              hint={t("install.fromDirectoryHint")}
              onClick={() => void chooseDirectory()}
            />
            <SourceButton
              icon={<Archive size={17} />}
              title={t("install.fromZip")}
              hint={t("install.fromZipHint")}
              onClick={() => void chooseZip()}
            />
          </div>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Link2
                size={15}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle"
              />
              <input
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void previewUrl();
                }}
                placeholder={t("install.urlPlaceholder")}
                className="w-full rounded-lg bg-surface-active py-2 pl-9 pr-3 text-body text-fg outline-none focus:bg-surface-hover"
              />
            </div>
            <button
              type="button"
              disabled={!url.trim()}
              onClick={() => void previewUrl()}
              className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent disabled:opacity-50"
            >
              {t("install.preview")}
            </button>
          </div>
          <button
            type="button"
            onClick={() => void chooseDirectory(true)}
            className="text-caption text-fg-muted underline-offset-2 hover:text-fg hover:underline"
          >
            {t("install.importLegacy")}
          </button>
          {installContext?.legacy_sources.length ? (
            <SkillInstallLegacySources
              sources={installContext.legacy_sources}
              onSelect={(path) =>
                void runPreview({
                  source: { type: SOURCE_TYPE.localDirectory, path },
                })
              }
            />
          ) : null}
        </div>
      )}

      {(phase === "previewing" || phase === "installing") && (
        <SkillInstallProgress phase={phase} installCount={selection.chosen.length} />
      )}

      {preview && (phase === "preview" || phase === "installing") && (
        <div className="space-y-4">
          <PathBlock path={preview.install_root} />
          <SkillInstallCandidates
            candidates={preview.candidates}
            selectedIds={selection.selectedIds}
            installedNames={installedSkillNames}
            onToggle={selection.toggle}
            onToggleAll={selection.toggleAll}
          />

          {selection.showBundleOption && (
            <SkillInstallBundleOption
              enabled={selection.bundleEnabled}
              name={selection.bundleName}
              onEnabledChange={selection.setBundleEnabled}
              onNameChange={selection.setBundleName}
            />
          )}

          <SkillInstallFiles files={selection.files} total={selection.fileTotal} />

          <SkillInstallRisks
            risks={selection.risks}
            confirmedRiskIds={selection.confirmedRiskIds}
            onConfirmedChange={selection.setConfirmedRiskIds}
          />

          {phase === "preview" && (
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={reset}
                className="rounded-lg px-3 py-2 text-body text-fg-muted"
              >
                {t("install.back")}
              </button>
              <button
                type="button"
                disabled={!selection.canCommit}
                onClick={() => void commit()}
                className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent disabled:opacity-50"
              >
                {selection.chosen.length > 1
                  ? t("install.confirmMany", { count: selection.chosen.length })
                  : t("install.confirm")}
              </button>
            </div>
          )}
        </div>
      )}

      {phase === "complete" && (
        <SkillInstallCompleteAlert installedNames={installedNames} onAgain={reset} />
      )}

      {error && <SkillInstallErrorAlert error={error} />}
    </section>
  );
}
