/**
 * 运行列表：状态栏弹层里当前提交的运行。
 * 点一行交给调用方（弹层开编辑区标签）；失败的运行可交给 Agent。
 */
import { useTranslation } from "react-i18next";
import type { CicdRun } from "../../generated/commands";
import { AssistMenu } from "../git-actions/AssistMenu";
import { STATE_ICON, stateIconClass } from "./cicdIcons";
import { runMeta, STATE_TONE } from "./cicdLogic";
import { assistCiFailure } from "./cicdNav";

interface Props {
  root: string;
  runs: CicdRun[];
  onOpen: (run: CicdRun) => void;
  /** 当前选中的运行（页面右侧正在显示的那一个）。 */
  selectedId?: string | null;
  /** 显示编号 / 分支 / 触发事件 / 时间（页面里的最近运行要，弹层不要）。 */
  showMeta?: boolean;
  emptyText: string;
  /** 交给 Agent 之后（弹层用来收起）。 */
  onAssisted?: () => void;
}

export function CicdRunList({
  root,
  runs,
  onOpen,
  selectedId = null,
  showMeta = false,
  emptyText,
  onAssisted,
}: Props) {
  const { t, i18n } = useTranslation("workspace");
  if (runs.length === 0) return <p className="text-caption text-fg-muted">{emptyText}</p>;
  return (
    <ul className="space-y-0.5">
      {runs.map((run) => {
        const Icon = STATE_ICON[run.state];
        const selected = run.id === selectedId;
        return (
          <li key={run.id} className="flex items-center gap-1">
            <button
              type="button"
              data-testid="cicd-run-row"
              aria-current={selected ? "true" : undefined}
              onClick={() => onOpen(run)}
              className={`flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-hover ${
                selected ? "bg-surface-active" : ""
              }`}
            >
              <Icon
                size={13}
                aria-hidden="true"
                className={`shrink-0 ${STATE_TONE[run.state]} ${stateIconClass(run.state)}`}
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{run.name}</span>
                {showMeta ? (
                  <span className="truncate text-caption text-fg-muted">
                    {runMeta(run, i18n.language)}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-caption text-fg-muted">
                {t(`cicd.state.${run.state}`)}
              </span>
            </button>
            {run.state === "failed" ? (
              <AssistMenu
                compact
                testId="cicd-run-assist"
                onPick={(target) => {
                  const extra = [run.name, run.commit, run.webUrl].filter((v): v is string => !!v);
                  assistCiFailure(root, { detail: null, files: [], extra }, target);
                  onAssisted?.();
                }}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
