"""The Me core as an in-process component of the desktop sidecar.

:mod:`app.lite.component.api` is the public surface (re-exported by the
``stabledge_mh`` wheel's top-level package). Everything else here is wiring:

* :mod:`.upstream` routes every upstream HTTP request of the core through the
  transport the sidecar injects, and turns key placeholders into the
  ``stabledge.upstream_auth`` request extension (key plan A, §8.3.1);
* :mod:`.host` holds the key / trust stand-ins: the host owns secrets and the
  trust list, the core only ever sees ``key_ref``;
* :mod:`.asgi` drives the existing routes in-process (no port, no server);
* :mod:`.core` builds the runtime and implements :class:`~.api.MeCore`.

Importing this package does no IO and imports no provider SDK.
"""
