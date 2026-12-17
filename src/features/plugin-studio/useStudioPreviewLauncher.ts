import { useEffect, useRef, useState } from "react";
import type { StudioPreviewSession } from "../../generated/commands";
import { startStudioPreview, validateStudioProject } from "./studioApi";

/** 没有本电脑模式 Worker 时直接启动预览所传的勾选结果。 */
const NO_LOCAL_MODE_WORKERS: readonly string[] = Object.freeze([]);

export interface StudioPreviewLauncherOptions {
  /** 面板的统一执行器：负责 busy 状态与错误展示。 */
  run: (operation: () => Promise<void>) => Promise<void>;
  onStarted: (session: StudioPreviewSession) => void;
  /** 面板当前的预览；面板重新挂载恢复已有预览时，据此补一次校验拿本电脑模式名单。 */
  preview?: StudioPreviewSession | null;
}

/** 预览前的本电脑模式勾选框状态；`openCount` 每次打开加一，用作勾选框的 key。 */
export interface StudioLocalModePrompt {
  workers: readonly string[];
  openCount: number;
}

export interface StudioPreviewLauncher {
  prompt: StudioLocalModePrompt | null;
  /** 用户点「预览」或「重新预览」：先校验，有本电脑模式 Worker 就弹勾选框。 */
  begin: () => Promise<void>;
  confirm: (selected: readonly string[]) => Promise<void>;
  cancel: () => void;
  /**
   * 当前预览对应的全部本电脑模式 Worker（校验报告里的名单，不是勾选结果）；
   * 还不知道时为 null，此时面板先不挂预览界面。
   */
  localModeWorkers: readonly string[] | null;
}

interface EpochWorkers {
  epoch: string;
  workers: readonly string[];
}

/**
 * 预览启动流程。只在用户点击时调宿主启动预览：挂载、重渲染都不会启动预览
 * （宿主 SURFACE_ONLY_COMMANDS 与 check-studio-preview-callsites 都按这个前提设计）。
 * 勾选结果不保存，每次打开勾选框都从全不勾开始。
 *
 * 本电脑模式名单按预览会话的 epoch 记住：启动时记下校验报告里的名单；面板重新挂载恢复
 * 已有预览（或开发安装换了会话）时不知道名单，补一次校验（只校验、不启动），失败按空名单。
 */
export function useStudioPreviewLauncher({
  run,
  onStarted,
  preview = null,
}: StudioPreviewLauncherOptions): StudioPreviewLauncher {
  const [prompt, setPrompt] = useState<StudioLocalModePrompt | null>(null);
  const [known, setKnown] = useState<EpochWorkers | null>(null);
  const openCount = useRef(0);

  const launch = async (selected: readonly string[], workers: readonly string[]) => {
    const session = await startStudioPreview(selected);
    setKnown({ epoch: session.epoch, workers });
    onStarted(session);
  };

  const begin = () =>
    run(async () => {
      const report = await validateStudioProject();
      const workers = report.local_mode_workers ?? [];
      if (workers.length === 0) {
        await launch(NO_LOCAL_MODE_WORKERS, NO_LOCAL_MODE_WORKERS);
        return;
      }
      openCount.current += 1;
      setPrompt({ workers, openCount: openCount.current });
    });

  const confirm = (selected: readonly string[]) => {
    const workers = prompt?.workers ?? NO_LOCAL_MODE_WORKERS;
    setPrompt(null);
    return run(() => launch(selected, workers));
  };

  const cancel = () => setPrompt(null);

  const epoch = preview?.epoch ?? null;
  const knownEpoch = known?.epoch ?? null;
  useEffect(() => {
    if (epoch === null || knownEpoch === epoch) return;
    let alive = true;
    // 包一层 Promise：校验同步抛错时也走下面的失败分支。
    void Promise.resolve()
      .then(() => validateStudioProject())
      .then((report) => report.local_mode_workers ?? NO_LOCAL_MODE_WORKERS)
      .catch(() => NO_LOCAL_MODE_WORKERS)
      .then((workers) => {
        if (alive) setKnown({ epoch, workers });
      });
    return () => {
      alive = false;
    };
  }, [epoch, knownEpoch]);

  const localModeWorkers = known !== null && known.epoch === epoch ? known.workers : null;
  return { prompt, begin, confirm, cancel, localModeWorkers };
}
