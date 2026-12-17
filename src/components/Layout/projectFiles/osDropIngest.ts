/**
 * 资源管理器拖入文件树后的落盘策略。
 *
 * 本地工作区继续 `fs_copy_path`；远程 SSH 目标走 `fs_transfer_paths`
 * （本机 → SFTP 流式上传），与联调组跨成员传输同一条命令。
 */
export async function ingestOsDrop(args: {
  sources: string[];
  destDir: string;
  remote: boolean;
  copyInto: (src: string, destDir: string) => Promise<string | null>;
  startTransfer?: (sources: string[], destDir: string, onComplete: () => void) => Promise<void>;
  reload: (dir: string) => void;
}): Promise<void> {
  if (args.sources.length === 0) return;
  if (args.remote) {
    if (!args.startTransfer) return;
    await args.startTransfer(args.sources, args.destDir, () => args.reload(args.destDir));
    return;
  }
  for (const src of args.sources) {
    await args.copyInto(src, args.destDir);
  }
  args.reload(args.destDir);
}
