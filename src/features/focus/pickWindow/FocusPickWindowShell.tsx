import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { currentFocusPickId } from "../../../platform/focusPickWindow";
import { logger } from "../../../platform/log";
import { FocusPickerModal } from "../components/FocusPickerModal";
import { FocusRegionModal } from "../components/FocusRegionModal";
import type { FocusFileTarget } from "../focusFiles";
import type { FocusRegions } from "../focusRegions";
import { useFocusStore } from "../focusStore";
import type { FocusCandidate } from "../focusTargets";
import type { FocusTerminalTarget } from "../focusTerminals";
import { bootstrapFocusPick, cancelFocusPick, submitFocusPick } from "./pickWindowApi";
import {
  initialCandidates,
  initialRegions,
  keepRegions,
  PICK_WINDOW_KINDS,
  toPickedTarget,
  type PickInitial,
} from "./pickWindowModel";
import { FocusPickReview } from "./FocusPickReview";

const NO_TERMINALS: FocusTerminalTarget[] = [];
const NO_FILES: FocusFileTarget[] = [];

type Phase = "loading" | "expired" | "pick" | "review" | "region" | "done";

interface Boot {
  initial: PickInitial | null;
  excludePids: number[];
  excludeHwnds: number[];
}

/**
 * 终端版专注的选择小窗（label `focus-picker-<pick_id>`）：先用图形版选择器选屏幕和窗口，
 * 再逐个设屏蔽与裁切，最后交给宿主转回终端版。Esc / 取消 / 关窗都按取消算；交完宿主关窗。
 */
export function FocusPickWindowShell() {
  const { t } = useTranslation("chat");
  const [pickId] = useState(currentFocusPickId);
  const [phase, setPhase] = useState<Phase>("loading");
  const [boot, setBoot] = useState<Boot | null>(null);
  const [picked, setPicked] = useState<FocusCandidate[]>([]);
  const [regions, setRegions] = useState<Record<string, FocusRegions>>({});
  const [regionTarget, setRegionTarget] = useState<FocusCandidate | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  // StrictMode 下 effect 会跑两遍；握手只做一次、结果只交一次。
  const booted = useRef(false);
  const settled = useRef(false);
  const { candidates, candidatesLoaded, loadCandidates } = useFocusStore(
    useShallow((s) => ({
      candidates: s.candidates,
      candidatesLoaded: s.candidatesLoaded,
      loadCandidates: s.loadCandidates,
    })),
  );

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    if (!pickId) {
      setPhase("expired");
      return;
    }
    bootstrapFocusPick(pickId, t("focus.picker.title"))
      .then((data) => {
        setBoot({
          initial: data.initial,
          excludePids: data.exclude_pids,
          excludeHwnds: data.exclude_hwnds,
        });
        setRegions(initialRegions(data.initial));
        void loadCandidates();
      })
      .catch((error: unknown) => {
        logger.warn("[focus-pick] bootstrap failed", error);
        setPhase("expired");
      });
  }, [pickId, t, loadCandidates]);

  // 候选列出来之后才挂选择器：它只在挂载时读一次初始选择。
  useEffect(() => {
    if (phase !== "loading" || !boot || !candidatesLoaded) return;
    setPicked(initialCandidates(boot.initial, candidates, boot.excludePids, boot.excludeHwnds));
    setPhase("pick");
  }, [phase, boot, candidatesLoaded, candidates]);

  const finish = (work: () => Promise<boolean>) => {
    if (!pickId || settled.current) return;
    settled.current = true;
    setSubmitting(true);
    setFailed(false);
    work()
      .then((delivered) => setPhase(delivered ? "done" : "expired"))
      .catch((error: unknown) => {
        logger.warn("[focus-pick] settle failed", error);
        settled.current = false;
        setFailed(true);
      })
      .finally(() => setSubmitting(false));
  };

  const cancel = () => finish(() => cancelFocusPick(pickId ?? ""));
  const submit = (targets: FocusCandidate[], kept: Record<string, FocusRegions>) =>
    finish(() =>
      submitFocusPick(
        pickId ?? "",
        targets.map((target) => toPickedTarget(target, t)),
        kept,
      ),
    );

  if (phase === "expired") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-app p-6">
        <p role="alert" className="text-center text-body text-fg-subtle">
          {t("focus.pickWindow.expired")}
        </p>
      </div>
    );
  }
  if (phase === "loading" || phase === "done" || !boot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-app p-6">
        {phase === "loading" && (
          <p className="text-center text-body text-fg-subtle">{t("focus.picker.loading")}</p>
        )}
      </div>
    );
  }
  if (phase === "pick") {
    return (
      <div className="min-h-screen bg-app">
        <FocusPickerModal
          initial={picked}
          initialTerminals={NO_TERMINALS}
          initialFiles={NO_FILES}
          kinds={PICK_WINDOW_KINDS}
          excludePids={boot.excludePids}
          excludeHwnds={boot.excludeHwnds}
          onCancel={cancel}
          onConfirm={(targets) => {
            const kept = keepRegions(regions, new Set(targets.map((target) => target.key)));
            setPicked(targets);
            setRegions(kept);
            // 一个都没选：直接交空选择，不必再进下一步。
            if (targets.length === 0) submit(targets, kept);
            else setPhase("review");
          }}
        />
      </div>
    );
  }
  if (phase === "region" && regionTarget) {
    const close = () => {
      setRegionTarget(null);
      setPhase("review");
    };
    return (
      <div className="min-h-screen bg-app">
        <FocusRegionModal
          candidate={regionTarget}
          initial={regions[regionTarget.key]}
          onCancel={close}
          onSave={(next) => {
            setRegions((current) =>
              keepRegions({ ...current, [regionTarget.key]: next ?? undefined }, null),
            );
            close();
          }}
        />
      </div>
    );
  }
  return (
    <div className="min-h-screen bg-app">
      <FocusPickReview
        targets={picked}
        regions={regions}
        submitting={submitting}
        failed={failed}
        onEditRegions={(target) => {
          setRegionTarget(target);
          setPhase("region");
        }}
        onBack={() => setPhase("pick")}
        onConfirm={() => submit(picked, regions)}
      />
    </div>
  );
}
