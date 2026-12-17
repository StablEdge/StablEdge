"""Proxy URL parsing: allowed schemes, no credentials, system fallback, safe log form."""

import pytest

from connector_app import net_proxy


@pytest.mark.parametrize("raw", [None, "", "   "])
def test_empty_means_follow_the_system(raw: object) -> None:
    assert net_proxy.parse_proxy_url(raw) is None
    assert net_proxy.httpx_options(None) == {"trust_env": True}
    assert net_proxy.websocket_proxy(None) is True


def test_http_proxy_is_normalised_and_overrides_the_system() -> None:
    url = net_proxy.parse_proxy_url(" HTTP://127.0.0.1:7890 ")
    assert url == "http://127.0.0.1:7890"
    assert net_proxy.httpx_options(url) == {"proxy": url, "trust_env": False}
    assert net_proxy.websocket_proxy(url) == url


@pytest.mark.parametrize(
    "raw",
    [
        "ftp://proxy:21",
        # 以下两条来自 Slack 的 test_proxy.py::test_explicit_bad_proxies_are_config_errors。
        "socks4://h:1",
        "http://:1",
        "http://user:pass@proxy:8080",
        "http://user@proxy:8080",
        "http://:99999",
        "not a url",
        "http://proxy:notaport",
        42,
    ],
)
def test_invalid_or_credentialed_urls_are_refused(raw: object) -> None:
    with pytest.raises(net_proxy.ProxyConfigError, match=net_proxy.PROXY_URL_INVALID):
        net_proxy.parse_proxy_url(raw)


def test_socks5_without_its_backend_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(net_proxy, "_socks_available", lambda: False)
    with pytest.raises(net_proxy.ProxyConfigError):
        net_proxy.parse_proxy_url("socks5://127.0.0.1:1080")
    # http 代理不需要这两个包（来自 Slack 的 test_socks_without_its_libraries_is_a_config_error）。
    assert net_proxy.parse_proxy_url("http://127.0.0.1:1080") == "http://127.0.0.1:1080"
    monkeypatch.setattr(net_proxy, "_socks_available", lambda: True)
    assert net_proxy.parse_proxy_url("socks5://127.0.0.1:1080") == "socks5://127.0.0.1:1080"


def test_log_form_drops_the_port() -> None:
    assert net_proxy.describe("http://10.0.0.2:7890") == "http://10.0.0.2"
    assert net_proxy.describe(None) == "system"
