"""StablEdge Me local core: the ``me`` distribution composition root.

The local core reuses the gateway's application services, provider
adapters and calculators unchanged, and swaps every server-side
dependency for a local one:

* configuration: ``<data-dir>/config.yaml`` (:mod:`app.lite.config_store`)
  instead of the PostgreSQL ``model_config`` / ``api_pool`` tables;
* credentials: ``key_ref`` entries resolved from host injection or the
  system keychain (:mod:`app.lite.credentials`), never stored in files;
* records: ``<data-dir>/data/core.db`` SQLite (:mod:`app.lite.core_db`);
* files: ``<data-dir>/files/`` (:mod:`app.lite.file_store`) instead of OSS;
* identity: two process-local tokens (:mod:`app.lite.auth`) instead of
  the DAB company scope claim.

Entry point: ``python -m app.lite serve --data-dir <dir>``. This package
never imports :mod:`app.main` (that module builds the server app at import).
"""
