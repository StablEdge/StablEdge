/**
 * 专注模式下输入框上方的一栏，本身就是画面选择区：没选时整栏点开选择弹窗，选了之后
 * 一格一个缩略图（终端、日志文件是最近几行文字）。选了终端或文件时下方多一块「报错触发」设置，
 * 选了任何目标都有「远程投送」设置。工作要求写在
 * 输入框里，开始专注在发送按钮上（见 `useFocusComposer`）。
 *
 * 专注中画面不能改（要改先结束），这里显示各画面状态、本次工作要求和结束按钮。
 */
import { useEffect, useState } from "react";
import { ChevronDown, Crop, Monitor, Plus, Square, X, Zap } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { DRAFT_FOCUS_KEY, EMPTY_FOCUS_CONFIG, useFocusStore } from "../focusStore";
import { hasRegions } from "../focusRegions";
import { processLabel, resolveTarget, type FocusCandidate } from "../focusTargets";
import { DEFAULT_REMOTE_CONFIG } from "../focusRemote";
import { DEFAULT_TERMINAL_RULES } from "../focusTerminals";
import { useFocusTerminalStore } from "../focusTerminalStore";
import { fileKey } from "../focusFiles";
import { useFocusFileStore } from "../focusFileStore";
import { useCandidateLabel } from "../useCandidateLabel";
import { useLiveTerminals } from "../useLiveTerminals";
import { FocusChangeLog } from "./FocusChangeLog";
import { FocusFileTile } from "./FocusFileTile";
import { FocusPickerModal } from "./FocusPickerModal";
import { FocusRegionModal } from "./FocusRegionModal";
import { FocusRemoteChip } from "./FocusRemoteChip";
import { FocusRemoteSettings } from "./FocusRemoteSettings";
import { FocusTerminalSettings } from "./FocusTerminalSettings";
import { FocusTerminalTile } from "./FocusTerminalTile";
const TILE =
  "relative flex h-16 w-28 shrink-0 flex-col overflow-hidden rounded-md border text-left";

export function FocusComposerBar({ threadId }: { threadId?: string | null }) {
  const { t } = useTranslation("chat");
  const threadKey = threadId ?? DRAFT_FOCUS_KEY;
  const labelOf = useCandidateLabel();
  const {
    config,
    session,
    error,
    candidates,
    candidatesLoaded,
    previews,
    loadCandidates,
    setTargets,
    setRegions,
    setTerminals,
    setTerminalRules,
    setFiles,
    setRemote,
    stop,
    clearError,
  } = useFocusStore(
    useShallow((s) => ({
      config: s.configByThread[threadKey] ?? EMPTY_FOCUS_CONFIG,
      session: s.sessionByThread[threadKey] ?? null,
      error: s.errorByThread[threadKey] ?? null,
      candidates: s.candidates,
      candidatesLoaded: s.candidatesLoaded,
      previews: s.previews,
      loadCandidates: s.loadCandidates,
      setTargets: s.setTargets,
      setRegions: s.setRegions,
      setTerminals: s.setTerminals,
      setTerminalRules: s.setTerminalRules,
      setFiles: s.setFiles,
      setRemote: s.setRemote,
      stop: s.stop,
      clearError: s.clearError,
    })),
  );
  const terminalSession = useFocusTerminalStore((s) => s.byThread[threadKey] ?? null);
  const fileWatches = useFocusFileStore((s) => s.byThread[threadKey] ?? null);
  const liveTerminals = useLiveTerminals();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [regionTarget, setRegionTarget] = useState<FocusCandidate | null>(null);
  useEffect(() => {
    if (!candidatesLoaded) void loadCandidates();
  }, [candidatesLoaded, loadCandidates]);

  const active = session !== null;
  const lostOf = (target: FocusCandidate) => {
    if (!candidatesLoaded) return null;
    const { status } = resolveTarget(target, candidates);
    return status === "ok" ? null : status;
  };
  const lostHint = (target: FocusCandidate, lost: "app_lost" | "frame_lost") => {
    if (target.kind === "display") {
      return t("focus.bar.displayLostHint", { name: labelOf(target) });
    }
    const name = processLabel(target.info.process_name);
    return t(lost === "app_lost" ? "focus.bar.appLostHint" : "focus.bar.frameLostHint", { name });
  };
  const watchOf = (target: FocusCandidate) =>
    session?.watches.find((w) => w.candidate.key === target.key) ?? null;
  const openPicker = () => setPickerOpen(true);
  const terminals = config.terminals ?? [];
  const terminalWatchOf = (shellId: string) =>
    terminalSession?.watches.find((w) => w.target.shellId === shellId) ?? null;
  const files = config.files ?? [];
  const hasTargets = config.targets.length > 0 || terminals.length > 0 || files.length > 0;
  return (
    <div className="sd-blink-hover flex flex-col gap-1.5">
      {!hasTargets ? (
        <button
          type="button"
          onClick={openPicker}
          className="flex h-16 w-full items-center justify-center gap-2 rounded-lg border border-line bg-user-message text-caption text-fg-muted transition-colors hover:border-brand-400"
        >
          <Monitor size={14} />
          <span className="sd-blink-text">{t("focus.bar.empty")}</span>
        </button>
      ) : (
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {terminals.map((target) => (
            <FocusTerminalTile
              key={target.shellId}
              target={target}
              tileClass={TILE}
              active={active}
              watch={terminalWatchOf(target.shellId)}
              lost={!active && !liveTerminals.some((info) => info.shell_id === target.shellId)}
              onRemove={() =>
                setTerminals(
                  threadKey,
                  terminals.filter((x) => x.shellId !== target.shellId),
                )
              }
            />
          ))}
          {files.map((target) => {
            const key = fileKey(target.source);
            return (
              <FocusFileTile
                key={key}
                target={target}
                tileClass={TILE}
                active={active}
                watch={fileWatches?.find((w) => fileKey(w.target.source) === key) ?? null}
                onRemove={() =>
                  setFiles(
                    threadKey,
                    files.filter((f) => fileKey(f.source) !== key),
                  )
                }
              />
            );
          })}
          {config.targets.map((target) => {
            const label = labelOf(target);
            const lost = active ? null : lostOf(target);
            const missing = lost !== null;
            const stopped = watchOf(target)?.stopped ?? null;
            const brokenLabel = lost
              ? t(lost === "app_lost" ? "focus.bar.appLost" : "focus.bar.frameLost")
              : stopped
                ? t(`focus.watch.stopped.${stopped.reason}`)
                : null;
            const preview = missing ? null : previews[target.key];
            const shielded = hasRegions(config.regions?.[target.key]);
            return (
              <div
                key={target.key}
                title={
                  lost
                    ? lostHint(target, lost)
                    : stopped
                      ? (stopped.message ?? t(`focus.watch.stopped.${stopped.reason}`))
                      : label
                }
                className={`group ${TILE} ${
                  brokenLabel ? "border-2 border-danger" : "border-line"
                }`}
              >
                <div className="relative flex min-h-0 flex-1 items-center justify-center bg-surface-active">
                  {preview ? (
                    <img
                      src={preview}
                      alt=""
                      className={`h-full w-full object-cover ${brokenLabel ? "grayscale" : ""}`}
                      draggable={false}
                    />
                  ) : (
                    !brokenLabel && <Monitor size={14} className="text-fg-subtle" />
                  )}
                  {brokenLabel && (
                    <div className="absolute inset-0 flex items-center justify-center gap-1 bg-danger/80 text-on-accent">
                      <X size={18} strokeWidth={3} className="shrink-0" />
                      <span className="text-micro font-semibold">{brokenLabel}</span>
                    </div>
                  )}
                </div>
                <div
                  className={`flex items-center gap-1 px-1.5 py-0.5 text-micro ${
                    brokenLabel ? "bg-danger/10 text-danger" : "text-fg-muted"
                  }`}
                >
                  {active && (
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${stopped ? "bg-danger" : "bg-success"}`}
                    />
                  )}
                  <span className={`truncate ${brokenLabel ? "" : "sd-blink-text"}`}>{label}</span>
                  {shielded && (
                    <Crop
                      size={10}
                      className="ml-auto shrink-0 text-brand-500"
                      aria-label={t("focus.bar.regionsSet")}
                    />
                  )}
                </div>
                {!active && !missing && (
                  <button
                    type="button"
                    onClick={() => setRegionTarget(target)}
                    title={t("focus.bar.editRegions")}
                    aria-label={t("focus.bar.editRegions")}
                    className="absolute left-0.5 top-0.5 rounded-full bg-scrim-soft p-0.5 text-on-scrim opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <Crop size={10} />
                  </button>
                )}
                {!active && (
                  <button
                    type="button"
                    onClick={() =>
                      setTargets(
                        threadKey,
                        config.targets.filter((c) => c.key !== target.key),
                      )
                    }
                    aria-label={t("focus.bar.removeTarget")}
                    className="absolute right-0.5 top-0.5 rounded-full bg-scrim-soft p-0.5 text-on-scrim opacity-0 transition-opacity group-hover:opacity-100"
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            );
          })}
          {!active && (
            <button
              type="button"
              onClick={openPicker}
              title={t("focus.bar.pickTargets")}
              aria-label={t("focus.bar.pickTargets")}
              className={`${TILE} items-center justify-center border-line bg-user-message text-fg-subtle transition-colors hover:border-brand-400 hover:text-fg`}
            >
              <Plus size={16} />
            </button>
          )}
        </div>
      )}

      {!active && (terminals.length > 0 || files.length > 0) && (
        <FocusTerminalSettings
          rules={config.terminalRules ?? DEFAULT_TERMINAL_RULES}
          hasTerminals={terminals.length > 0}
          hasFiles={files.length > 0}
          onChange={(rules) => setTerminalRules(threadKey, rules)}
        />
      )}
      {!active && hasTargets && (
        <FocusRemoteSettings
          value={config.remote ?? DEFAULT_REMOTE_CONFIG}
          onChange={(remote) => setRemote(threadKey, remote)}
        />
      )}

      {active && (
        <div className="flex items-center gap-2 px-0.5">
          <span
            className="min-w-0 flex-1 truncate text-caption text-fg-muted"
            title={config.systemPrompt || undefined}
          >
            {config.systemPrompt
              ? t("focus.bar.prompt", { text: config.systemPrompt })
              : t("focus.bar.noPrompt")}
          </span>
          {terminalSession?.exec && (
            <span className="flex shrink-0 items-center gap-1 rounded-full bg-warning/10 px-2 py-0.5 text-caption text-warning">
              <Zap size={10} />
              {t("focus.terminal.execChip", { count: terminalSession.watches.length })}
            </span>
          )}
          <FocusRemoteChip threadKey={threadKey} />
          <button
            type="button"
            onClick={() => setLogOpen((open) => !open)}
            aria-expanded={logOpen}
            className="flex shrink-0 items-center gap-1 text-caption text-fg-subtle hover:text-fg-muted"
          >
            {t("focus.bar.changes", { count: session.changes.length })}
            <ChevronDown
              size={11}
              className={`transition-transform ${logOpen ? "rotate-180" : ""}`}
            />
          </button>
          <button
            type="button"
            onClick={() => void stop(threadKey)}
            className="flex shrink-0 items-center gap-1 rounded-full bg-danger px-2.5 py-0.5 text-caption font-medium text-on-accent transition-opacity hover:opacity-90"
          >
            <Square size={10} />
            {t("focus.bar.stop")}
          </button>
        </div>
      )}

      {active && logOpen && <FocusChangeLog session={session} />}

      {error && (
        <div className="flex items-start gap-2 px-0.5 text-caption text-danger">
          <span className="flex-1 break-all">{error}</span>
          <button
            type="button"
            onClick={() => clearError(threadKey)}
            aria-label={t("focus.bar.dismissError")}
            className="p-0.5"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {pickerOpen && (
        <FocusPickerModal
          initial={config.targets}
          initialTerminals={terminals}
          initialFiles={files}
          onCancel={() => setPickerOpen(false)}
          onConfirm={(targets, pickedTerminals, pickedFiles) => {
            setPickerOpen(false);
            setTargets(threadKey, targets);
            setTerminals(threadKey, pickedTerminals);
            setFiles(threadKey, pickedFiles);
          }}
        />
      )}
      {regionTarget && (
        <FocusRegionModal
          candidate={regionTarget}
          initial={config.regions?.[regionTarget.key]}
          onCancel={() => setRegionTarget(null)}
          onSave={(regions) => {
            setRegions(threadKey, regionTarget.key, regions);
            setRegionTarget(null);
          }}
        />
      )}
    </div>
  );
}
