import { useEffect, useState } from "react";
import { Monitor, RefreshCw } from "../../../shared/ui/icons";
import type { TerminalSessionInfo } from "../../../generated/commands";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { isLinuxHost } from "../../../platform/hostPlatform";
import { useTerminalStore } from "../../../stores/terminalStore";
import { useFocusStore } from "../focusStore";
import { dialogKindsOf, needsCapabilityCheck, visualKindsOf } from "../focusCapabilities";
import { addFileTarget, fileKey, type FocusFileTarget } from "../focusFiles";
import { ALL_FOCUS_PICKER_KINDS, type FocusPickerKind } from "../focusPickerKinds";
import { isExcludedWindow, showNoCandidatesNote, type FocusCandidate } from "../focusTargets";
import { terminalTarget, type FocusTerminalTarget } from "../focusTerminals";
import { useFocusTerminalStore } from "../focusTerminalStore";
import { useLiveTerminals } from "../useLiveTerminals";
import { usePortalPicks } from "../usePortalPicks";
import { useFocusCapabilities, visualUnavailableState } from "../useVisualUnavailableNote";
import { FocusFilePickerSection } from "./FocusFilePickerSection";
import { FocusSystemDialogButtons } from "./FocusSystemDialogButtons";
import { FocusTargetCard } from "./FocusTargetCard";
import { FocusTerminalCard } from "./FocusTerminalCard";
import { FocusVisualUnavailableNote } from "./FocusVisualUnavailableNote";

const NO_TERMINALS: TerminalSessionInfo[] = [];
const NO_IDS: readonly number[] = [];

export interface FocusPickerModalProps {
  initial: FocusCandidate[];
  initialTerminals: FocusTerminalTarget[];
  initialFiles: FocusFileTarget[];
  onConfirm: (
    targets: FocusCandidate[],
    terminals: FocusTerminalTarget[],
    files: FocusFileTarget[],
  ) => void;
  onCancel: () => void;
  /** 能选哪几类；缺省全部。不含 `terminal` 时不读终端列表。 */
  kinds?: readonly FocusPickerKind[];
  /** 这些进程的窗口不出现在候选里（终端版自己的窗口）。 */
  excludePids?: readonly number[];
  /** 这些句柄的窗口也不出现（终端版所在的那扇顶层窗口）。 */
  excludeHwnds?: readonly number[];
}

type PickerViewProps = FocusPickerModalProps & {
  kinds: readonly FocusPickerKind[];
  terminals: TerminalSessionInfo[];
};

/** 用缩略图选这条对话要盯的应用内终端、日志文件、显示器与应用窗口。 */
export function FocusPickerModal(props: FocusPickerModalProps) {
  const kinds = props.kinds ?? ALL_FOCUS_PICKER_KINDS;
  return kinds.includes("terminal") ? (
    <PickerWithLiveTerminals {...props} kinds={kinds} />
  ) : (
    <PickerView {...props} kinds={kinds} terminals={NO_TERMINALS} />
  );
}

/** 只有能选终端时才挂终端列表的 hook（它一挂上就重拉列表）。 */
function PickerWithLiveTerminals(props: Omit<PickerViewProps, "terminals">) {
  const terminals = useLiveTerminals();
  return <PickerView {...props} terminals={terminals} />;
}

function PickerView({
  initial,
  initialTerminals,
  initialFiles,
  onConfirm,
  onCancel,
  kinds,
  excludePids = NO_IDS,
  excludeHwnds = NO_IDS,
  terminals,
}: PickerViewProps) {
  const { t } = useTranslation("chat");
  const withTerminals = kinds.includes("terminal");
  const withFiles = kinds.includes("file");
  const {
    candidates: allCandidates,
    candidatesLoaded,
    loadingCandidates,
    previews,
    loadCandidates,
  } = useFocusStore(
    useShallow((s) => ({
      candidates: s.candidates,
      candidatesLoaded: s.candidatesLoaded,
      loadingCandidates: s.loadingCandidates,
      previews: s.previews,
      loadCandidates: s.loadCandidates,
    })),
  );
  // 按类别与排除的窗口（进程 / 句柄）筛；缺省（图形版）不筛，原样就是 store 的那一份。
  const candidates =
    kinds === ALL_FOCUS_PICKER_KINDS && excludePids.length === 0 && excludeHwnds.length === 0
      ? allCandidates
      : allCandidates.filter(
          (c) => kinds.includes(c.kind) && !isExcludedWindow(c, excludePids, excludeHwnds),
        );
  const [selected, setSelected] = useState<string[]>(() => initial.map((c) => c.key));
  const [selectedShells, setSelectedShells] = useState<string[]>(() =>
    initialTerminals.map((target) => target.shellId),
  );
  const terminalPreviews = useFocusTerminalStore((s) => s.previews);
  const refreshTerminalPreview = useFocusTerminalStore((s) => s.refreshPreview);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  const shellIds = terminals.map((info) => info.shell_id).join("\n");
  useEffect(() => {
    if (!shellIds) return;
    for (const shellId of shellIds.split("\n")) void refreshTerminalPreview(shellId);
  }, [shellIds, refreshTerminalPreview]);

  const portal = usePortalPicks(initial);
  // 上次选的窗口可能已经关了（句柄只在本次开机有效），只认当前列得出来的；终端同理。
  // 系统弹框选的不在列表里，另算。
  const shown = [...candidates, ...portal.picks.filter((c) => kinds.includes(c.kind))];
  const picked = shown.filter((c) => selected.includes(c.key));
  const pickedTerminals = terminals
    .filter((info) => selectedShells.includes(info.shell_id))
    .map(terminalTarget);
  const toggleIn =
    (setter: typeof setSelected) =>
    (key: string): void =>
      setter((keys) => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]));
  const toggle = toggleIn(setSelected);
  const toggleShell = toggleIn(setSelectedShells);
  const [files, setFiles] = useState(initialFiles);
  const [selectedFiles, setSelectedFiles] = useState(() =>
    initialFiles.map((f) => fileKey(f.source)),
  );
  const toggleFile = toggleIn(setSelectedFiles);
  const pickedFiles = withFiles
    ? files.filter((f) => selectedFiles.includes(fileKey(f.source)))
    : [];
  const total = picked.length + pickedTerminals.length + pickedFiles.length;
  // 一个画面都没列出来时问宿主：是这台机器盯不了（说明原因），还是只是此刻没有。
  // Linux 上每次都问：要知道是列出来挑还是由系统弹框选、截窗口会不会带上挡在前面的内容。
  const noteNeeded = candidatesLoaded && needsCapabilityCheck(kinds, candidates.length);
  const caps = useFocusCapabilities(
    noteNeeded || (candidatesLoaded && isLinuxHost() && visualKindsOf(kinds).length > 0),
  );
  const unavailable = visualUnavailableState(noteNeeded, caps, kinds);
  const dialogKinds = dialogKindsOf(kinds, caps);
  const pickViaDialog = async (kind: "display" | "window") => {
    const candidate = await portal.select(kind);
    if (!candidate) return;
    setSelected((keys) => [...keys.filter((k) => k !== candidate.key), candidate.key]);
  };
  const cancel = () => {
    portal.settle([]);
    onCancel();
  };
  const confirm = () => {
    portal.settle(picked.map((c) => c.key));
    onConfirm(picked, pickedTerminals, pickedFiles);
  };

  const group = (title: string, items: FocusCandidate[], note?: string) =>
    items.length > 0 && (
      <section>
        <h3 className="mb-2 text-caption font-medium text-fg-muted">{title}</h3>
        {note && <p className="-mt-1 mb-2 text-caption text-fg-subtle">{note}</p>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
          {items.map((candidate) => (
            <FocusTargetCard
              key={candidate.key}
              candidate={candidate}
              preview={previews[candidate.key]}
              selected={selected.includes(candidate.key)}
              onToggle={() => toggle(candidate.key)}
            />
          ))}
        </div>
      </section>
    );

  return (
    <AppModal variant="workspace" onClose={cancel}>
      <AppModalHeader
        title={t("focus.picker.title")}
        icon={<Monitor size={16} className="text-brand-500" />}
        closeLabel={t("focus.picker.cancel")}
      />
      <AppModalBody className="flex flex-col gap-5">
        {terminals.length > 0 && (
          <section>
            <h3 className="mb-2 text-caption font-medium text-fg-muted">
              {t("focus.picker.terminals")}
            </h3>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
              {terminals.map((info) => (
                <FocusTerminalCard
                  key={info.shell_id}
                  info={info}
                  target={terminalTarget(info)}
                  preview={terminalPreviews[info.shell_id]}
                  selected={selectedShells.includes(info.shell_id)}
                  onToggle={() => toggleShell(info.shell_id)}
                />
              ))}
            </div>
          </section>
        )}
        {withFiles && (
          <FocusFilePickerSection
            files={files}
            selected={selectedFiles}
            onToggle={toggleFile}
            onAdd={(target) => {
              const key = fileKey(target.source);
              setFiles((list) => addFileTarget(list, target));
              setSelectedFiles((keys) => (keys.includes(key) ? keys : [...keys, key]));
            }}
          />
        )}
        {!candidatesLoaded || unavailable === "pending" ? (
          <p className="py-10 text-center text-body text-fg-subtle">{t("focus.picker.loading")}</p>
        ) : unavailable ? (
          <FocusVisualUnavailableNote
            note={unavailable}
            withAlternatives={withTerminals && withFiles}
          />
        ) : dialogKinds.length === 0 && showNoCandidatesNote(shown.length, terminals.length) ? (
          <p className="py-10 text-center text-body text-fg-subtle">{t("focus.picker.empty")}</p>
        ) : (
          <>
            {dialogKinds.length > 0 && (
              <FocusSystemDialogButtons
                kinds={dialogKinds}
                busy={portal.busy}
                failed={portal.failed}
                onPick={(kind) => void pickViaDialog(kind)}
              />
            )}
            {group(
              t("focus.picker.displays"),
              shown.filter((c) => c.kind === "display"),
              // 这种会话里拿不到本应用窗口在屏上的位置，盯整块屏时挡不掉自己界面的变化。
              caps?.selection === "system_dialog"
                ? t("focus.picker.displaysSelfUnmasked")
                : undefined,
            )}
            {group(
              t("focus.picker.windows"),
              shown.filter((c) => c.kind === "window"),
              caps?.windows_include_overlap ? t("focus.picker.windowsOverlap") : undefined,
            )}
          </>
        )}
      </AppModalBody>
      <AppModalFooter align="between">
        <button
          type="button"
          onClick={() => {
            void loadCandidates();
            if (withTerminals) void useTerminalStore.getState().refreshList();
          }}
          disabled={loadingCandidates}
          className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
        >
          <RefreshCw size={14} className={loadingCandidates ? "animate-spin" : ""} />
          {t("focus.picker.refresh")}
        </button>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={cancel}
            className="rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
          >
            {t("focus.picker.cancel")}
          </button>
          <button
            type="button"
            onClick={confirm}
            className="rounded-lg bg-brand-500 px-4 py-2 text-body text-on-accent transition-opacity hover:opacity-90"
          >
            {t("focus.picker.confirm", { count: total })}
          </button>
        </div>
      </AppModalFooter>
    </AppModal>
  );
}
