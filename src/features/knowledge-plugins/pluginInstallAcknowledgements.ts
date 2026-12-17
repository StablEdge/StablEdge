/** 安装审阅框（`PluginInstallPreview`）底部的确认项。 */
import type { TFunction } from "i18next";
import {
  ACKNOWLEDGEMENT_TONE,
  type AcknowledgementItem,
} from "../../shared/ui/previewAcknowledgement";

const LIST_SEPARATOR = "、";

export interface InstallAcknowledgementInput {
  t: TFunction;
  version: string;
  alreadyInstalled: boolean;
  unsigned: boolean;
  hasWorkspace: boolean;
  trustedWorkers: readonly string[];
}

/**
 * 确认项的条数、顺序、文案与改版前一一对应；原来的两条横幅并进确认项的第二行，同一句话只说
 * 一次。未签名包不出外链图片确认项（未签名确认项替代它），外链图片的提示就跟在未签名说明后面，
 * 不能因为横幅删掉而丢。外链图片是告知，其余三条是风险。
 */
export function installAcknowledgements({
  t,
  version,
  alreadyInstalled,
  unsigned,
  hasWorkspace,
  trustedWorkers,
}: InstallAcknowledgementInput): AcknowledgementItem[] {
  const items: AcknowledgementItem[] = [];
  if (alreadyInstalled) {
    items.push({
      text: t("plugins.install.reinstallAcknowledgement", { version }),
      tone: ACKNOWLEDGEMENT_TONE.WARNING,
    });
  }
  const remoteImagesWarning = t("plugins.install.remoteImagesWarning");
  if (unsigned) {
    const unsignedWarning = t("plugins.install.unsignedWarning");
    items.push({
      text: t("plugins.install.unsignedAcknowledgement"),
      detail: hasWorkspace ? [unsignedWarning, remoteImagesWarning] : unsignedWarning,
      tone: ACKNOWLEDGEMENT_TONE.WARNING,
    });
  } else if (hasWorkspace) {
    items.push({
      text: t("plugins.install.remoteImagesAcknowledgement"),
      detail: remoteImagesWarning,
      tone: ACKNOWLEDGEMENT_TONE.NOTICE,
    });
  }
  if (trustedWorkers.length > 0) {
    items.push({
      text: t("plugins.install.trustedAcknowledgement", {
        workers: trustedWorkers.join(LIST_SEPARATOR),
      }),
      tone: ACKNOWLEDGEMENT_TONE.WARNING,
    });
  }
  return items;
}
