import { create } from "zustand";
import type { IssueListView } from "./list/constants";

/**
 * 打开待办页时要落到哪：视图、选中的待接入（弹出接入弹窗）/ 同事派来待接受的任务（`offerId` 是
 * share_uuid，弹出任务卡）/ 任务、或直接打开新建对话框。
 */
export interface IssuesPageRequest {
  tab?: IssueListView;
  intakeId?: string;
  offerId?: string;
  issueId?: string;
  create?: boolean;
}

/**
 * 「打开待办页」的跨页请求（消息中心的待办条目、「查看全部待办」等处投递）。
 *
 * 与 `issueDraftRequestStore` 同一套路：发起方只投递；`useCrossPageRequestNavigation` 看见请求
 * 切到待办页，待办页挂上后用 `take` 取走并落到对应页签 / 条目。切页时不清——待办页此刻可能还没挂载。
 */
interface IssuesPageRequestState {
  request: IssuesPageRequest | null;
  /** 每次请求自增，已在待办页时同样的请求连发两次也能被看见。 */
  seq: number;
  open: (request: IssuesPageRequest) => void;
  take: () => IssuesPageRequest | null;
}

export const useIssuesPageRequestStore = create<IssuesPageRequestState>((set, get) => ({
  request: null,
  seq: 0,
  open: (request) => set((state) => ({ request, seq: state.seq + 1 })),
  take: () => {
    const request = get().request;
    if (request) set({ request: null });
    return request;
  },
}));
