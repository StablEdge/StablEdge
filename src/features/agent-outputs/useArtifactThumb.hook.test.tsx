import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../stores/remoteWorkspacePath", () => ({ isRemoteWorkspacePath: () => false }));

import { resetArtifactPreviewStateForTests } from "./artifactPreviewCache";
import { ARTIFACT_THUMB_ROOT_MARGIN, useArtifactThumb } from "./useArtifactThumb";

/** 可手动触发的 IntersectionObserver 桩。 */
class ObserverStub {
  static instances: ObserverStub[] = [];
  target: Element | null = null;
  disconnected = false;
  constructor(
    private readonly callback: IntersectionObserverCallback,
    readonly options?: IntersectionObserverInit,
  ) {
    ObserverStub.instances.push(this);
  }
  observe(target: Element) {
    this.target = target;
  }
  disconnect() {
    this.disconnected = true;
  }
  unobserve() {}
  takeRecords() {
    return [];
  }
  enter() {
    const entry = { isIntersecting: true, target: this.target } as IntersectionObserverEntry;
    this.callback([entry], this as unknown as IntersectionObserver);
  }
}

function item(name: string) {
  return { fileName: name, storedPath: `conv/${name}`, threadId: "t1", fileSize: 10, createdAt: 1 };
}

function Probe({ name }: { name: string }) {
  const { ref, state } = useArtifactThumb(item(name));
  return <div ref={ref} data-testid={name} data-status={state.status} />;
}

const calls = (cmd: string) => invokeCmdMock.mock.calls.filter(([name]) => name === cmd);
const flush = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));

beforeEach(() => {
  resetArtifactPreviewStateForTests();
  ObserverStub.instances = [];
  vi.stubGlobal("IntersectionObserver", ObserverStub);
  invokeCmdMock
    .mockReset()
    .mockImplementation(async (cmd: string, args: { storedPath?: string }) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) return `D:/abs/${args.storedPath}`;
      if (cmd === CMD.FS_READ_IMAGE_THUMBNAIL)
        return { thumbnail_data_url: "data:image/png;base64,T" };
      return undefined;
    });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useArtifactThumb", () => {
  it(`进视口（rootMargin ${ARTIFACT_THUMB_ROOT_MARGIN}）之前什么都不读`, async () => {
    render(<Probe name="a.png" />);
    await flush();
    expect(invokeCmdMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("a.png").dataset.status).toBe("pending");

    const [observer] = ObserverStub.instances;
    expect(observer.options?.rootMargin).toBe(ARTIFACT_THUMB_ROOT_MARGIN);
    act(() => observer.enter());

    await waitFor(() => expect(screen.getByTestId("a.png").dataset.status).toBe("ready"));
    expect(observer.disconnected).toBe(true);
    expect(calls(CMD.AGENT_OUTPUT_RESOLVE)).toHaveLength(1);
  });

  it("同时最多读 3 个；卸载后排队的不再读，读到一半的不再往下读", async () => {
    const pending: Array<(path: string) => void> = [];
    invokeCmdMock.mockImplementation((cmd: string) => {
      if (cmd === CMD.AGENT_OUTPUT_RESOLVE) {
        return new Promise<string>((done) => pending.push(done));
      }
      return Promise.resolve({ thumbnail_data_url: "data:image/png;base64,T" });
    });
    const names = ["1.png", "2.png", "3.png", "4.png", "5.png"];
    const { unmount } = render(
      <>
        {names.map((name) => (
          <Probe key={name} name={name} />
        ))}
      </>,
    );
    act(() => {
      for (const observer of ObserverStub.instances) observer.enter();
    });
    await flush();
    expect(calls(CMD.AGENT_OUTPUT_RESOLVE)).toHaveLength(3);

    unmount();
    for (const done of pending) done("D:/abs/x.png");
    await flush();

    expect(calls(CMD.AGENT_OUTPUT_RESOLVE)).toHaveLength(3);
    expect(calls(CMD.FS_READ_IMAGE_THUMBNAIL)).toHaveLength(0);
  });

  it("没有 IntersectionObserver 的环境直接当作可见", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Probe name="b.png" />);
    await waitFor(() => expect(screen.getByTestId("b.png").dataset.status).toBe("ready"));
  });
});
