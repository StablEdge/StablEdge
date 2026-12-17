import { useState, type ReactNode } from "react";
import type { TabReorderPlacement } from "../../../shared/ui/tabDropGeometry";
import { useTranslation } from "react-i18next";
import { CAPSULE_FRAME_CLASS, GHOST_SLAVE_TAB_CLASS } from "./constants";
import type { CapsuleRun } from "./capsuleLayout";
import { SlaveMenuButton } from "./SlaveMenuButton";

export interface CapsuleGhost {
  id: string;
  title: string;
}

export interface CapsuleFrameProps {
  run: CapsuleRun;
  ownerId: string;
  activeSlaveId: string | null;
  /** 固定展开时未打开的协作对话占位。 */
  ghosts: CapsuleGhost[];
  onOpenSlave: (id: string) => void;
  /** 下拉里的协作对话拖到本栏松手。 */
  onDropSlave?: (id: string, targetId: string | null, placement: TabReorderPlacement) => void;
  children: ReactNode;
}

/**
 * 主从标签组：一个外框负责底色和圆角，里面依次是主标签、组内从标签和末尾的小 ▾（用户 11-03）。
 * 固定展开时已开的从对话全部常驻，并追加未打开从对话的占位；下拉仍保留，用来取消固定。
 */
export function CapsuleFrame({
  run,
  ownerId,
  activeSlaveId,
  ghosts,
  onOpenSlave,
  onDropSlave,
  children,
}: CapsuleFrameProps) {
  const { t } = useTranslation("chat");
  // 用 state 而非 ref：外框挂上后要触发重渲，下拉才拿得到定位基准。
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setFrame}
      className={CAPSULE_FRAME_CLASS}
      data-testid="master-capsule"
      data-master-id={run.masterId}
      data-active-slave={activeSlaveId ?? undefined}
      data-expanded={run.expanded || undefined}
    >
      {children}
      {ghosts.map((ghost) => (
        <button
          key={ghost.id}
          type="button"
          className={GHOST_SLAVE_TAB_CLASS}
          title={t("masterSlave.capsule.ghostHint")}
          data-testid="capsule-ghost-slave"
          onClick={() => onOpenSlave(ghost.id)}
        >
          <span className="truncate">{ghost.title}</span>
        </button>
      ))}
      <SlaveMenuButton
        masterId={run.masterId}
        ownerId={ownerId}
        activeSlaveId={activeSlaveId}
        expanded={run.expanded}
        onOpenSlave={onOpenSlave}
        onDropSlave={onDropSlave}
        anchor={frame}
      />
    </div>
  );
}
