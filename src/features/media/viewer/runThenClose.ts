/**
 * 「把焦点或内容带到别处」的动作（打开方式、在文件夹中显示、添加到输入框……）：
 * 成功后关闭查看器，失败时查看器保持打开并给出原因。
 *
 * 成功 = 动作正常返回（Promise resolve）且结果不是 `false`；
 * 失败 = 抛错 / reject，或返回 `false`（如没有可投递的输入框）。
 */
import type {
  OpenMenuEntry,
  OpenMenuGroups,
} from "../../../components/Chat/chatCards/openMenuTypes";
import { mediaCommandErrorMessage, reportMediaFailure } from "./mediaActions";
import type { MediaFailureKind } from "./mediaViewerConstants";

/** 动作返回 `false` 时抛出的失败；`message` 是给用户看的原因。 */
export class MediaActionFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MediaActionFailedError";
  }
}

/** 执行，成功后调 `close`；失败原样抛出（`false` 结果转成 `MediaActionFailedError`）。 */
export async function runThenClose(
  action: () => unknown,
  close: () => void,
  falseResultMessage: string,
): Promise<void> {
  const result = await action();
  if (result === false) throw new MediaActionFailedError(falseResultMessage);
  close();
}

/** 失败原因 → 错误条正文：动作自带的原因 > 宿主错误码文案 > 异常消息。 */
export function mediaFailureMessage(error: unknown): string | undefined {
  if (error instanceof MediaActionFailedError) return error.message;
  const known = mediaCommandErrorMessage(error);
  if (known) return known;
  return error instanceof Error && error.message ? error.message : undefined;
}

export interface MediaFailureReport {
  kind: MediaFailureKind;
  title: string;
  /** 动作返回 `false` 时的原因。 */
  falseResultMessage: string;
}

/** 按钮用：执行，成功后关闭；失败进查看器错误条，查看器保持打开。返回是否成功。 */
export async function runThenCloseOrReport(
  action: () => unknown,
  close: () => void,
  report: MediaFailureReport,
): Promise<boolean> {
  try {
    await runThenClose(action, close, report.falseResultMessage);
    return true;
  } catch (error: unknown) {
    reportMediaFailure(report.kind, report.title, mediaFailureMessage(error));
    return false;
  }
}

/**
 * 菜单用：给 `closesViewer(entry)` 为真的项包上「成功后关闭查看器」。
 * 失败照常抛出，交给菜单自带的红字（菜单层级在查看器之上，看得见）；勾选项、占位行不动。
 */
export function closeViewerAfter(
  groups: OpenMenuGroups,
  closesViewer: (entry: OpenMenuEntry) => boolean,
  close: () => void,
  falseResultMessage: string,
): OpenMenuGroups {
  return groups.map((group) =>
    group.map((entry): OpenMenuEntry => {
      const run = entry.run;
      if (!run || entry.toggle || !closesViewer(entry)) return entry;
      return { ...entry, run: () => runThenClose(run, close, falseResultMessage) };
    }),
  );
}
