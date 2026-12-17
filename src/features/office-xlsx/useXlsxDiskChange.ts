/**
 * Canvas Excel 感知「磁盘被别处改了」（0.4.5 Canvas 设默认 A 线，差距表第 4、33 项）：Agent 改文件、版本恢复、
 * 拒绝待定改动后，磁盘同步（editorFileReload）会给按路径的 xlsx 标签更新大小和修改时间。这里盯标签上的
 * 这两个值，变了就调 onChange，由编辑控制器决定原地重开还是先问。有未保存改动的标签也会被 stat，
 * 见 editorFileReload 的 `statsWhileDirty`。
 *
 * 只认「标签上的值变了，且和我已知的磁盘状态不同」：
 * - 已知状态在会话打开时自己 stat 一次拿（标签上的值可能还是切走前的旧值）；
 * - 自己保存写的盘经 ack(结果) 记成已知，不当成外部改动；保存冲突处理完经 ackDisk() 重新 stat 记下；
 * - busy（正在保存）时不判断，等保存结束再看。
 * stat 失败（单测里没有宿主、文件已删）时不盯，标签关闭等别处处理。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab } from "../../stores/editorTabs";
import type { XlsxSessionHandle } from "./data/xlsxSessionClient";

export type XlsxDiskStat = { byteSize: number; modifiedMs: number | null };

function statKey(stat: XlsxDiskStat): string {
  return `${stat.byteSize}:${stat.modifiedMs ?? ""}`;
}

async function readDiskKey(path: string): Promise<string> {
  const meta = await invokeCmd(CMD.FS_STAT, { path });
  return statKey({ byteSize: meta.size, modifiedMs: meta.modified_ms ?? null });
}

function useTabStatKey(path: string): string | null {
  return useEditorStore((s) => {
    const tab = s.tabs.find((candidate) => isFileTab(candidate) && candidate.path === path);
    return tab && isFileTab(tab) ? statKey(tab) : null;
  });
}

export type XlsxDiskChange = {
  /** 自己保存成功：写出的大小和修改时间记成已知。 */
  ack: (stat: XlsxDiskStat) => void;
  /** 重新 stat 一次记成已知（保存冲突处理完，磁盘状态已经交给用户决定过）。 */
  ackDisk: () => Promise<void>;
};

export function useXlsxDiskChange({
  path,
  session,
  busy,
  onChange,
}: {
  path: string;
  session: XlsxSessionHandle;
  busy: boolean;
  onChange: () => void;
}): XlsxDiskChange {
  const tabKey = useTabStatKey(path);
  /** 我已知的磁盘状态；null = 还没拿到，不判断。 */
  const known = useRef<string | null>(null);
  /** 上次同步时标签上的值：标签值没动就不算新消息（哪怕它还是旧的）。 */
  const seen = useRef<string | null>(null);
  const [baseline, setBaseline] = useState(0);

  useEffect(() => {
    let alive = true;
    known.current = null;
    readDiskKey(path)
      .then((key) => {
        if (!alive) return;
        known.current = key;
        const tab = useEditorStore
          .getState()
          .tabs.find((candidate) => isFileTab(candidate) && candidate.path === path);
        seen.current = tab && isFileTab(tab) ? statKey(tab) : null;
        setBaseline((n) => n + 1);
      })
      .catch((error: unknown) => {
        if (alive) logger.warn(`Excel 磁盘状态读取失败 (${path}): ${String(error)}`);
      });
    return () => {
      alive = false;
    };
  }, [path, session]);

  useEffect(() => {
    if (busy || tabKey === null || known.current === null) return;
    if (tabKey === seen.current) return;
    seen.current = tabKey;
    if (tabKey === known.current) return;
    known.current = tabKey;
    onChange();
  }, [baseline, busy, onChange, tabKey]);

  const ack = useCallback((stat: XlsxDiskStat) => {
    known.current = statKey(stat);
  }, []);

  const ackDisk = useCallback(async () => {
    known.current = await readDiskKey(path).catch(() => known.current);
  }, [path]);

  return { ack, ackDisk };
}
