/**
 * 连接向导的挂载点：主窗口里只挂这一个，谁调 `openConnectWizard` 都在这里弹出来。
 *
 * IM 平台不在向导里另画表单：已经知道是 IM 平台、或在第一步选了 IM 平台，就换成远端控制现有的
 * 添加渠道向导（账号、凭据、测试连接都是它那一套）。渠道保存后把实际配置写回远端控制的状态
 * 仓库并全量对一次账（与远端控制页同一做法），再把结果交给调用方——渠道一保存就交，不等那个向导
 * 最后一步「等第一条消息」走完；重新保存不重复交。
 */
import { useRef, useState } from "react";
import type { ChannelConfig, ConnectPlatformId } from "../../../generated/commands";
import type { ChannelKind } from "../../remote-control/channelCatalog";
import { RemoteControlSetupWizard } from "../../remote-control/RemoteControlSetupWizard";
import {
  refreshRemoteControlStatus,
  useRemoteControlStatusStore,
} from "../../remote-control/remoteControlStatusStore";
import { channelKindOf, channelOffered } from "../connectHubModel";
import { ConnectWizard } from "./ConnectWizard";
import type { ConnectWizardRequest } from "./connectWizardModel";
import { closeConnectWizard, useConnectWizardStore } from "./connectWizardStore";

interface ChannelPick {
  platform: ConnectPlatformId;
  kind: ChannelKind;
}

/** 请求里指定的平台是可以接入的 IM 渠道时，直接进添加渠道向导。 */
function channelPickOf(request: ConnectWizardRequest): ChannelPick | null {
  const platform = request.platform;
  const kind = platform ? channelKindOf(platform) : null;
  return platform && kind && channelOffered(kind) ? { platform, kind } : null;
}

export function ConnectWizardHost() {
  const request = useConnectWizardStore((state) => state.request);
  const serial = useConnectWizardStore((state) => state.serial);
  if (!request) return null;
  // 每打开一次都是新的一轮：上一轮选到哪一步、填了什么都不带过来。
  return <ConnectWizardSession key={serial} request={request} />;
}

function ConnectWizardSession({ request }: { request: ConnectWizardRequest }) {
  const [channel, setChannel] = useState<ChannelPick | null>(() => channelPickOf(request));
  const reported = useRef(false);

  if (!channel) {
    return (
      <ConnectWizard
        request={request}
        onPickChannel={(platform, kind) => setChannel({ platform, kind })}
        onClose={closeConnectWizard}
      />
    );
  }

  const onConfigured = (saved: ChannelConfig) => {
    useRemoteControlStatusStore.getState().setConfig(saved);
    refreshRemoteControlStatus();
    if (reported.current) return;
    reported.current = true;
    request.returnTo?.({ platform: channel.platform, target: null });
  };

  return (
    <RemoteControlSetupWizard
      initialKind={channel.kind}
      onClose={closeConnectWizard}
      onConfigured={onConfigured}
    />
  );
}
