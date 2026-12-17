/**
 * 同事提示条的会话内状态（只在内存里，重启后恢复；登出时由 `resetUserStores` 重置）。
 *
 * - `dismissed`：点 × 时各条目的到达标记。之后有新的到达，提示条才再出现（见 `hasArrivalSince`）。
 * - `intakeBaseline`：第一次读到待接受列表时已有的待处理单。新单不在铃铛里，没有服务端的已读状态，
 *   所以只把这之后新到的算进提示条，和系统通知「第一次读到只记不弹」同一口径。
 * - `intakeRead`：在提示条里点过「查看」或标过已读的新单。只影响提示条，不改这条单本身。
 *
 * 提示条是账号级的，不属于某个对话，所以状态不按对话分。
 */
import { create } from "zustand";
import type { IntakeListing } from "../../../generated/commands";
import { pendingIds } from "../../issues/intake/intakeNotify";

interface ColleagueStripState {
  dismissed: ReadonlySet<string> | null;
  intakeBaseline: ReadonlySet<string> | null;
  intakeRead: ReadonlySet<string>;
  dismiss: (stamps: readonly string[]) => void;
  /** 第一次读到列表时记下基线；之后不再改。 */
  observeIntake: (listing: IntakeListing | null) => void;
  markIntakeRead: (ids: readonly string[]) => void;
}

const NONE_READ: ReadonlySet<string> = new Set();

export const useColleagueStripStore = create<ColleagueStripState>()((set, get) => ({
  dismissed: null,
  intakeBaseline: null,
  intakeRead: NONE_READ,
  dismiss: (stamps) => set({ dismissed: new Set(stamps) }),
  observeIntake: (listing) => {
    if (!listing || get().intakeBaseline) return;
    set({ intakeBaseline: pendingIds(listing) });
  },
  markIntakeRead: (ids) => {
    const current = get().intakeRead;
    const fresh = ids.filter((id) => !current.has(id));
    if (fresh.length > 0) set({ intakeRead: new Set([...current, ...fresh]) });
  },
}));
