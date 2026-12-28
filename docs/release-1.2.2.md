# Caps 1.2.2

- Fixed model downloads hanging for several minutes at `0% · Waiting for data` (or timing out) on dual-stack networks with blackholed IPv6 by adding RFC 8305 Happy Eyeballs connection dialing (`250 ms` IPv6-to-IPv4 fallback) to the Python download worker.
- Fixed model downloads failing on macOS (`SSL: CERTIFICATE_VERIFY_FAILED` while fetching shared speech resources) by configuring the standalone Python runtime's `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` from `certifi` when no valid system CA bundle is set.
- Fixed a Content Security Policy inline-style violation on the macOS first-run setup progress bar and refreshed startup diagnostics automatically as soon as macOS runtime installation completes.
- Improved macOS ad-hoc code signing and DMG packaging reliability in the Apple Silicon release workflow.
