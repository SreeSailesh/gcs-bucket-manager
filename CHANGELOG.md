# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] - 2026-04-23

### Added

- **Authentication** — Service account JSON key upload or paste, JWT signing via Web Crypto API
- **Dashboard** — KPI strip, donut chart (live vs non-current), top buckets bar chart
- **Bucket List** — Searchable, paginated table with storage breakdown, lifecycle and retention columns
- **Folder Navigation** — Drill into bucket prefixes with breadcrumb navigation
- **Object Table** — Sortable, filterable, paginated object list with multi-select
- **Parallel Loading** — Concurrent bucket scanning (6 workers) with live progress UI
- **Delete Live Objects** — Scan and delete all live objects across entire bucket
- **Delete Non-current Objects** — Scan and delete all versioned/noncurrent objects
- **Delete Selected** — Bulk delete selected objects from the object table
- **High-Concurrency Deletion** — Up to 80 concurrent DELETE requests
- **Jobs Monitor** — Background job tracker with progress bars, cancel, error reporting
- **Lifecycle Policy Management** — Full CRUD for lifecycle rules with all GCS conditions and actions
- **Retention Policy** — View/edit retention duration, permanent lock, event-based hold
- **Toast Notifications** — Success, error, info toasts
- **Responsive Design** — Desktop-first layout with tablet support
- **Security** — Credentials held in-memory only, no persistence, XSS-safe HTML escaping
