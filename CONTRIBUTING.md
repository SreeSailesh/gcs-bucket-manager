# Contributing to GCS Bucket Manager

Thank you for your interest in contributing! This guide will help you get started.

## How to Contribute

### Reporting Bugs

1. Check [existing issues](../../issues) to avoid duplicates
2. Open a new issue with:
   - Clear title and description
   - Steps to reproduce
   - Expected vs actual behavior
   - Browser and OS information

### Suggesting Features

1. Open an issue with the **feature request** label
2. Describe the use case and expected behavior
3. Explain why this would benefit other users

### Submitting Code

1. **Fork** the repository
2. **Create a branch** from `main`:
   ```bash
   git checkout -b feature/your-feature-name
   ```
3. **Make your changes** — keep commits small and focused
4. **Test** your changes in multiple browsers (Chrome, Firefox, Edge)
5. **Submit a pull request** with a clear description of changes

## Development Setup

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/gcs-bucket-manager.git
cd gcs-bucket-manager

# Serve locally — use VS Code Live Server, or Python:
python -m http.server 8080
```

Open `http://localhost:8080` in your browser.

## Project Structure

```
index.html      — App shell, sidebar, views, modals
styles.css      — Design system, all component styles
script.js       — Application logic (~1400 lines, single-file architecture)
```

## Code Style

- **No frameworks or build tools** — this is intentionally vanilla HTML/CSS/JS
- Use `const`/`let` (never `var`)
- Use template literals for HTML generation
- Follow existing naming conventions (`App.module.method`)
- Use `escHtml()` for all user/API-provided content rendered as HTML
- Keep functions short and focused

## Testing

Since this is a client-side app with no build step, testing is manual:

1. Authenticate with a test service account
2. Verify the feature works across Dashboard, Buckets, and Detail views
3. Test edge cases (empty buckets, large buckets, network errors)
4. Check the browser console for errors

## Security Guidelines

- **Never** commit credentials or API keys
- **Never** log sensitive data (tokens, private keys) to the console
- Always use `escHtml()` when rendering dynamic content to prevent XSS
- All network requests must use HTTPS

## Code of Conduct

Be respectful, constructive, and inclusive. We follow the [Contributor Covenant](https://www.contributor-covenant.org/version/2/1/code_of_conduct/).

## Questions?

Open an issue or start a discussion. We're happy to help!
