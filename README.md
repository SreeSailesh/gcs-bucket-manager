# GCS Bucket Manager

A production-quality, **100% client-side** web application for managing Google Cloud Storage buckets, objects, lifecycle policies, and retention settings. Zero server dependencies — runs entirely in your browser.

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Platform](https://img.shields.io/badge/platform-Browser-green.svg)

> **⚠️ DISCLAIMER:** This software can **permanently and irreversibly delete data** from Google Cloud Storage. It is provided **"as is" without any warranty**. The authors are **not responsible** for any data loss, credential exposure, cloud costs, or damages resulting from the use of this software. **Use at your own risk.** See [DISCLAIMER.md](DISCLAIMER.md) for full details.

---

## ✨ Features

### Core Functionality
- **Dashboard** — KPI strip (buckets, total storage, live/non-current breakdown), donut chart, top buckets visualization
- **Bucket Management** — Search, pagination, storage breakdown bars per bucket
- **Folder Navigation** — Drill into folders with breadcrumb navigation
- **Object Management** — Sortable/filterable table, multi-select, pagination
- **Parallel Loading** — Scans all buckets concurrently (6 workers) with live progress UI

### Delete Operations
- **Delete Live Objects** — Removes all current/live versions across entire bucket
- **Delete Non-current Objects** — Removes all versioned/deleted objects (noncurrent)
- **Delete Selected** — Multi-select objects and delete in bulk
- **High-Concurrency Deletion** — Up to 80 concurrent DELETE requests for maximum throughput
- **Background Jobs** — All delete operations run in background with Jobs Monitor tab

### Lifecycle Policy Management
- **Full CRUD** — Create, edit, delete lifecycle rules
- **All GCS Conditions Supported**:
  - Age (days)
  - Created Before (date)
  - Number of Newer Versions
  - Live State (live only / non-current only)
  - Days Since Noncurrent Time
  - Noncurrent Time Before
  - Days Since Custom Time
  - Custom Time Before
  - Matches Storage Class
  - Matches Prefix
  - Matches Suffix
- **All Actions**: Delete, SetStorageClass, AbortIncompleteMultipartUpload

### Retention Policy Management
- **View/Edit** retention duration (days, hours, minutes)
- **Lock Retention** — Permanent, irreversible lock with confirmation
- **Event-Based Hold** — Enable/disable default event-based hold on new objects

### User Experience
- **Toast Notifications** — Success, error, info messages
- **Jobs Monitor** — Track background operations with progress, cancel support
- **Error Reporting** — Captures and displays actual GCS API error messages
- **Responsive Design** — Desktop-first, tablet-compatible

---

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         index.html                               │
│  ├── Sidebar (Dashboard, Buckets, Jobs navigation)              │
│  ├── Auth View (file upload / JSON paste)                       │
│  ├── Loading View (parallel bucket scan progress)               │
│  ├── Dashboard View (KPIs, charts)                              │
│  ├── Buckets View (table with lifecycle/retention columns)      │
│  ├── Bucket Detail View (folder nav, objects table)             │
│  ├── Jobs Monitor View (background operations)                  │
│  └── Modals (confirmation, retention, lifecycle)                │
├─────────────────────────────────────────────────────────────────┤
│                         styles.css                               │
│  └── Full design system: CSS variables, components, responsive  │
├─────────────────────────────────────────────────────────────────┤
│                         script.js                                │
│  ├── Utilities      — formatBytes(), formatDuration(), escHtml()│
│  ├── JWT/Crypto     — createSignedJWT() via Web Crypto API      │
│  ├── GCSApi         — REST API wrapper                          │
│  │   ├── authenticate()                                         │
│  │   ├── listBuckets(), getBucket(), listObjects()              │
│  │   ├── deleteObject(), batchDelete()                          │
│  │   ├── updateRetentionPolicy(), lockRetentionPolicy()         │
│  │   ├── updateDefaultEventBasedHold()                          │
│  │   └── getLifecycle(), setLifecycle()                         │
│  ├── App.auth       — Auth flow (validate → JWT → token)        │
│  ├── App.data       — Parallel bucket scanning (6 workers)      │
│  ├── App.dashboard  — KPI cards + donut chart + top buckets     │
│  ├── App.buckets    — Bucket table with search/pagination       │
│  ├── App.bucketDetail — Folder nav, object table, delete ops    │
│  ├── App.jobs       — Background job tracker with live updates  │
│  ├── App.lifecycle  — Lifecycle rules CRUD modal                │
│  ├── App.modal      — Confirmation modal                        │
│  └── App.toast      — Toast notifications                       │
└─────────────────────────────────────────────────────────────────┘
```

---

## 🚀 Quick Start

### 1. Open the App

> **No dependencies. No npm. No packages. Just 3 files — HTML, CSS, JS.**

The simplest way is to use **VS Code Live Server** (right-click `index.html` → "Open with Live Server").

Alternatively, if you have Python installed, run from the project folder:

```bash
python -m http.server 8080
```

Then open `http://localhost:8080` in your browser.

> **Why not just double-click `index.html`?**
> The app uses the Web Crypto API to sign JWTs. This API requires a "secure context" (HTTP server or HTTPS), and most browsers block it on `file://` URLs. A simple local server solves this.

### 2. Prepare a Service Account Key

1. Go to [Google Cloud Console → IAM → Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts)
2. Create or select a service account
3. Grant the **Storage Admin** role (or custom role with required permissions)
4. Create a JSON key and download it

**Required Permissions:**
- `storage.buckets.list`
- `storage.buckets.get`
- `storage.buckets.update` (for retention/lifecycle)
- `storage.objects.list`
- `storage.objects.get`
- `storage.objects.delete`

### 3. Authenticate

- Upload your JSON key file **OR** paste the JSON content
- Click **Authenticate**

### 4. Manage Your Storage

- Browse buckets on the Dashboard or Buckets tab
- Click a bucket to view objects and folders
- Use action buttons to delete objects or edit policies

---

## 🔄 Application Flow

```
┌──────────────────┐
│   Auth Screen    │
│  (Upload/Paste)  │
└────────┬─────────┘
         │ Validate JSON
         ▼
┌──────────────────┐
│  Create JWT &    │
│  Sign with RSA   │
│ (Web Crypto API) │
└────────┬─────────┘
         │ Exchange JWT for access token
         ▼
┌──────────────────┐
│  Loading Screen  │
│  (Parallel scan  │
│   6 workers)     │
└────────┬─────────┘
         │ All buckets scanned
         ▼
┌──────────────────┐
│    Dashboard     │
│  (KPIs, Charts)  │
└────────┬─────────┘
         │ Click bucket
         ▼
┌──────────────────┐
│  Bucket Detail   │
│ (Folder nav,     │
│  object table)   │
└────────┬─────────┘
         │ Delete action
         ▼
┌──────────────────┐
│   Jobs Monitor   │
│ (Background ops, │
│  progress, error)│
└──────────────────┘
```

---

## 🔐 Security Model

| Aspect | Implementation |
|--------|----------------|
| **Credential Storage** | In-memory only (JavaScript variables) |
| **Persistence** | None — closing the tab clears everything |
| **Network** | Direct HTTPS to `storage.googleapis.com` and `oauth2.googleapis.com` |
| **Server** | None — 100% client-side |
| **Token Lifetime** | 1 hour (JWT `exp` claim) |

### ⚠️ Security Considerations

1. **Private Key Exposure** — The service account private key is loaded into the browser. This is acceptable for:
   - Local development
   - Internal tools on trusted networks
   - Personal use

2. **For Production** — Consider:
   - Using a backend proxy that holds credentials
   - Using OAuth 2.0 with user consent flow
   - Running on trusted internal networks only

---

## ⚠️ Limitations

| Limitation | Details |
|------------|---------|
| **Token Expiry** | Access token expires after 1 hour. Re-authenticate if you see 401 errors. |
| **No Auto-Refresh** | Token is not automatically refreshed. Manual re-auth required. |
| **Large Buckets** | Buckets with millions of objects will be slow to scan and list. |
| **CORS** | GCS supports CORS for browser requests, but some bucket configurations may block requests. |
| **Browser Memory** | Very large operations may consume significant browser memory. |
| **No Create/Upload** | This tool is for management only — cannot create buckets or upload objects. |
| **Single Project** | Operates on one GCP project at a time (from the service account). |

---

## 🔧 Troubleshooting

### Authentication Errors

**"Failed to authenticate" / 401 Unauthorized**
- Your access token has expired (tokens last 1 hour). Click **Sign Out** and re-authenticate with your service account key.
- Confirm the JSON key file is valid and not corrupted — it should have `"type": "service_account"` at the top level.
- Check that the service account is not disabled in [Google Cloud Console → IAM → Service Accounts](https://console.cloud.google.com/iam-admin/serviceaccounts).

**"Invalid key" / JWT signing error**
- The private key in your JSON may be malformed. Re-download a fresh JSON key from Google Cloud Console and try again.
- Make sure you're uploading the full JSON key file, not just the private key PEM.

**"403 Forbidden" on bucket or object operations**
- The service account lacks the required permissions. Ensure it has the `Storage Admin` role, or at minimum the individual permissions listed in the Quick Start section.
- If the bucket has uniform bucket-level access enabled, object-level ACLs are irrelevant — check IAM at the bucket or project level.

---

### CORS Errors

**Requests blocked in the browser console with a CORS error**
- GCS supports CORS for browser requests, but your bucket may not have a CORS configuration set. You can add one via `gsutil` or the Cloud Console:
  ```bash
  gsutil cors set cors.json gs://YOUR_BUCKET
  ```
  A permissive `cors.json` for local development:
  ```json
  [{"origin": ["*"], "method": ["GET", "DELETE", "PUT"], "responseHeader": ["Content-Type"], "maxAgeSeconds": 3600}]
  ```
- Note: CORS configuration is per-bucket. The OAuth2 token exchange (`oauth2.googleapis.com`) does not require CORS — only the Storage API calls do.

**App doesn't load / Web Crypto API not available**
- The app must be served over HTTP or HTTPS — it will not work when opened directly as a `file://` URL. Use `python -m http.server 8080` or VS Code Live Server as described in Quick Start.

---

### Performance & Large Buckets

**Loading screen hangs or takes a very long time**
- Buckets with a very large number of objects (millions+) take longer to scan. The progress bar will update bucket-by-bucket — let it complete.
- If a specific bucket consistently causes the scan to stall, it may be hitting GCS API rate limits. Try refreshing — the 6 worker threads will retry automatically on transient errors.

**Delete operations are slow**
- Deletion throughput depends on GCS API rate limits for your project (default: ~1,000 object operations/second). The app uses up to 80 concurrent DELETE requests for maximum throughput. If you're seeing throttling (`429 Too Many Requests` in the Jobs Monitor), GCS is rate-limiting your project — this resolves on its own.

**Browser tab crashes or becomes unresponsive**
- Very large delete operations (millions of objects) consume significant browser memory. Consider breaking the operation into smaller batches by using prefix filters to scope the deletion.

---

### Jobs Monitor

**Job shows errors but some objects were deleted**
- Batch deletes are best-effort. If the GCS batch API endpoint is unavailable, the app falls back to individual DELETE requests. Errors shown per-object are the actual GCS API error messages.
- Re-run the delete operation — already-deleted objects will return `404 Not Found` (counted as success) and the job will complete cleanly.

**Jobs disappear after closing the tab**
- Job history is stored in memory only and does not persist across page reloads or tab closes. This is by design — credentials are also cleared on close.

---

## 📁 File Structure

```text
GCS-Bucket-Manager/
├── index.html          # App shell and HTML structure
├── styles.css          # Complete styling and design system
├── script.js           # Application logic (~1400 lines)
├── README.md           # This file
├── LICENSE             # MIT License
├── DISCLAIMER.md       # Full legal disclaimer (data loss, credentials, liability)
├── CHANGELOG.md        # Version history
├── CONTRIBUTING.md     # Contribution guidelines
├── SECURITY.md         # Security policy and vulnerability reporting
├── CODE_OF_CONDUCT.md  # Community code of conduct
└── .gitignore          # Excludes credentials and OS/IDE files
```

---

## 🛠️ API Reference

### GCSApi Methods

| Method | Description |
|--------|-------------|
| `authenticate(serviceAccount)` | Exchange JWT for access token |
| `listBuckets()` | List all buckets in project |
| `getBucket(name)` | Get bucket metadata |
| `listObjects(bucket, options)` | List objects with pagination, versions, prefix, delimiter |
| `deleteObject(bucket, name, generation)` | Delete single object |
| `batchDelete(bucket, items)` | Batch delete up to 100 objects |
| `updateRetentionPolicy(bucket, seconds)` | Set retention duration |
| `lockRetentionPolicy(bucket, metageneration)` | Permanently lock retention |
| `updateDefaultEventBasedHold(bucket, enabled)` | Enable/disable event-based hold |
| `getLifecycle(bucket)` | Get lifecycle rules |
| `setLifecycle(bucket, rules)` | Replace all lifecycle rules |

---

## 🤝 Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## 🔒 Security

For security concerns, see [SECURITY.md](SECURITY.md). **Do not open public issues for vulnerabilities.**

## 📄 License

MIT License — see [LICENSE](LICENSE) for details.

## 📋 Changelog

See [CHANGELOG.md](CHANGELOG.md) for version history.

---

## 🙏 Acknowledgments

- Built with vanilla JavaScript (no frameworks)
- Uses Google Cloud Storage JSON API v1
- JWT signing via Web Crypto API (SubtleCrypto)

---

> **⚠️ DISCLAIMER:** This software is provided "as is" without warranty of any kind. The authors are not responsible for any data loss, credential exposure, cloud costs, or damages. This tool can permanently delete data. **Use at your own risk.** See [DISCLAIMER.md](DISCLAIMER.md) for full legal terms.
