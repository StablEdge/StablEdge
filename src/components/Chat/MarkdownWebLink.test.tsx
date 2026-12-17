import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownWebLink } from "./MarkdownWebLink";
import { __resetSiteFaviconCacheForTests, siteName } from "./siteFavicon";
import { LiveMarkdownBlockContext } from "../../features/chat/markdown-links/liveMarkdownBlock";

const fetchBrowserFavicon = vi.hoisted(() => vi.fn(async (_url: string) => null as string | null));
const openChatUrl = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const openChatUrlInEditor = vi.hoisted(() => vi.fn());
const openExternal = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../stores/browserTabManager", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../stores/browserTabManager")>()),
  fetchBrowserFavicon,
}));
vi.mock("../../platform/shell", () => ({ openExternal }));
vi.mock("../../features/chat-peek/openFromChat", () => ({
  openChatUrl,
  openChatUrlInEditor,
  wantsDirectOpen: (e?: { ctrlKey?: boolean; metaKey?: boolean }) => !!(e?.ctrlKey || e?.metaKey),
}));

beforeEach(() => {
  vi.clearAllMocks();
  __resetSiteFaviconCacheForTests();
});

describe("MarkdownWebLink", () => {
  it("shows the site name for a bare url and falls back to the globe icon", async () => {
    const { container } = render(
      <MarkdownWebLink href="https://www.example.com/docs/a?b=1">
        https://www.example.com/docs/a?b=1
      </MarkdownWebLink>,
    );
    expect(screen.getByTestId("chat-web-link")).toHaveTextContent("example.com");
    await waitFor(() =>
      expect(fetchBrowserFavicon).toHaveBeenCalledWith("https://www.example.com/"),
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg.lucide-globe")).not.toBeNull();
  });

  it("keeps the link title and shows the fetched favicon", async () => {
    fetchBrowserFavicon.mockResolvedValueOnce("data:image/png;base64,AAAA");
    const { container } = render(
      <MarkdownWebLink href="https://react.dev/learn">React 文档</MarkdownWebLink>,
    );
    expect(screen.getByTestId("chat-web-link")).toHaveTextContent("React 文档");
    await waitFor(() =>
      expect(container.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,AAAA"),
    );
  });

  it("fetches each site's icon once", async () => {
    render(
      <>
        <MarkdownWebLink href="https://react.dev/a">a</MarkdownWebLink>
        <MarkdownWebLink href="https://react.dev/b">b</MarkdownWebLink>
      </>,
    );
    await waitFor(() => expect(fetchBrowserFavicon).toHaveBeenCalledTimes(1));
  });

  it("opens through the chat router and Ctrl-click goes direct", async () => {
    const user = userEvent.setup();
    render(<MarkdownWebLink href="https://react.dev/learn">React</MarkdownWebLink>);
    await user.click(screen.getByTestId("chat-web-link"));
    expect(openChatUrl).toHaveBeenLastCalledWith("https://react.dev/learn", { direct: false });

    await user.keyboard("{Control>}");
    await user.click(screen.getByTestId("chat-web-link"));
    await user.keyboard("{/Control}");
    expect(openChatUrl).toHaveBeenLastCalledWith("https://react.dev/learn", { direct: true });
  });

  it("offers the built-in and system browsers from the menu", async () => {
    const user = userEvent.setup();
    render(<MarkdownWebLink href="https://react.dev/learn">React</MarkdownWebLink>);
    await user.click(screen.getByTestId("chat-web-link-menu"));
    await user.click(await screen.findByText("link.openInSystemBrowser"));
    expect(openExternal).toHaveBeenCalledWith("https://react.dev/learn");

    await user.click(screen.getByTestId("chat-web-link-menu"));
    await user.click(await screen.findByText("link.openInBuiltinBrowser"));
    expect(openChatUrlInEditor).toHaveBeenCalledWith("https://react.dev/learn");
  });
});

describe("MarkdownWebLink code variant", () => {
  it("shows the original code text with the port instead of the site name", () => {
    const { container } = render(
      <MarkdownWebLink href="http://127.0.0.1:8787/" variant="code">
        http://127.0.0.1:8787/
      </MarkdownWebLink>,
    );
    const link = screen.getByTestId("chat-web-link");
    expect(link).toHaveTextContent("http://127.0.0.1:8787/");
    expect(link).toHaveAttribute("href", "http://127.0.0.1:8787/");
    expect(container.querySelector("a code")).toHaveTextContent("http://127.0.0.1:8787/");
  });
});

describe("MarkdownWebLink in a live streaming block", () => {
  it("does not fetch the favicon while the block is still being written", async () => {
    render(
      <LiveMarkdownBlockContext.Provider value>
        <MarkdownWebLink href="http://exa">http://exa</MarkdownWebLink>
      </LiveMarkdownBlockContext.Provider>,
    );
    expect(screen.getByTestId("chat-web-link")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchBrowserFavicon).not.toHaveBeenCalled();
  });

  it("fetches once the block is no longer live", async () => {
    const { rerender } = render(
      <LiveMarkdownBlockContext.Provider value>
        <MarkdownWebLink href="https://react.dev/learn">React</MarkdownWebLink>
      </LiveMarkdownBlockContext.Provider>,
    );
    rerender(
      <LiveMarkdownBlockContext.Provider value={false}>
        <MarkdownWebLink href="https://react.dev/learn">React</MarkdownWebLink>
      </LiveMarkdownBlockContext.Provider>,
    );
    await waitFor(() => expect(fetchBrowserFavicon).toHaveBeenCalledWith("https://react.dev/"));
  });
});

describe("siteName", () => {
  it("drops the www prefix", () => {
    expect(siteName("https://www.github.com/x")).toBe("github.com");
    expect(siteName("http://localhost:5173/")).toBe("localhost");
  });
});
