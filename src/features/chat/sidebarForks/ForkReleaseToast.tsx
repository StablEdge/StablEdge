import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { dismissUndoToast, showUndoToast } from "../../../shared/ui/undoToastStore";
import { useForkReleaseStore } from "./forkReleaseStore";
import { FORK_RELEASE_TOAST_MS } from "./constants";

/**
 * 释放 fork 后的可撤销提示（Q345）：经共用的 `shared/ui/UndoToast` 显示，几秒后自动消失，
 * 点「撤销」放回原对话下。本组件只负责把释放记录投递成提示，渲染由同处挂载的 `UndoToastHost` 做。
 */
export function ForkReleaseToast() {
  const { t } = useTranslation("workspace");
  const seq = useForkReleaseStore((s) => s.last?.seq);
  const shownRef = useRef<number | null>(null);

  useEffect(() => {
    if (seq === undefined) {
      // 释放记录被撤销 / 放回：撤掉还挂着的提示。
      if (shownRef.current !== null) dismissUndoToast(shownRef.current);
      shownRef.current = null;
      return;
    }
    shownRef.current = showUndoToast({
      message: t("sidebar.forkReleased"),
      testId: "fork-release-toast",
      durationMs: FORK_RELEASE_TOAST_MS,
      actions: [
        {
          key: "undo",
          label: t("sidebar.forkReleaseUndo"),
          onSelect: () => useForkReleaseStore.getState().undo(),
        },
      ],
      onClose: () => {
        const fork = useForkReleaseStore.getState();
        if (fork.last?.seq === seq) fork.dismiss();
      },
    });
  }, [seq, t]);

  return null;
}
