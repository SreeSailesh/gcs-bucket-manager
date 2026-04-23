# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in this project, please report it responsibly.

**Do NOT open a public issue for security vulnerabilities.**

Instead, please email the maintainers directly or use GitHub's [private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) feature.

We will acknowledge receipt within 48 hours and aim to release a fix within 7 days for critical issues.

## Security Design

### How Credentials Are Handled

| Aspect | Detail |
| ------ | ------ |
| Storage | In-memory JavaScript variables only |
| Persistence | None — no cookies, localStorage, sessionStorage, or IndexedDB |
| Transmission | HTTPS only, directly to Google APIs (`storage.googleapis.com`, `oauth2.googleapis.com`) |
| Cleanup | Closing the browser tab clears all data |
| Token Lifetime | 1 hour (JWT `exp` claim) |

### XSS Prevention

All dynamic content rendered into the DOM is escaped via `escHtml()`, which sanitizes `& < > " '` characters.

### Known Limitations

1. **Private key in browser** — The service account private key is loaded into browser memory for JWT signing. This is inherent to the client-side architecture. For high-security environments, use a backend proxy instead.

2. **No CSP headers** — Since this is a static file served locally, Content Security Policy headers depend on the HTTP server used. When deploying, configure appropriate CSP headers.

3. **No token refresh** — The access token expires after 1 hour. The app does not auto-refresh; users must re-authenticate.

## Supported Versions

| Version | Supported |
| ------- | --------- |
| 1.0.x   | ✅ Yes    |
