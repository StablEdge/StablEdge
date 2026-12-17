# Provide IP address classification utilities shared by SSRF guards
import ipaddress


def ip_is_dangerous(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """
    Return ``True`` when ``ip`` falls into a network we must not call.

    Catches loopback, RFC1918 / RFC4193, link-local (covers the
    cloud-metadata ``169.254.169.254``), multicast, reserved, and the
    unspecified address. IPv4-mapped IPv6 (e.g. ``::ffff:127.0.0.1``)
    and 6to4 / Teredo wrappers are unwrapped and re-checked so a
    cleverly encoded loopback address still trips the guard.

    Shared by the reference-image fetch and the ASR audio download.

    Wrapped IPv4 is unwrapped *first*: before CPython 3.12.4 / 3.11.10
    (gh-113171) ``is_private`` is true for the whole ``::ffff:0:0/96``
    block, so ``::ffff:8.8.8.8`` was refused on older interpreters only.
    Judging the embedded IPv4 address gives the same answer on every version.

    :param ip: parsed IPv4 or IPv6 address.
    :return: whether the address must be refused.
    """
    if isinstance(ip, ipaddress.IPv6Address):
        mapped = ip.ipv4_mapped or ip.sixtofour
        if mapped is not None:
            return ip_is_dangerous(mapped)
    if (
        ip.is_loopback
        or ip.is_private
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    ):
        return True
    return False
