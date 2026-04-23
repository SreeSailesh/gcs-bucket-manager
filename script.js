/**
 * GCS Bucket Manager — Script
 *
 * Features:
 *   1. Parallel bucket loading with live progress
 *   2. First-level folder view with breadcrumbs
 *   3. Background delete jobs (scan+delete pipeline) with Jobs Monitor
 *   4. Full GCS Lifecycle Policy management (all conditions/actions)
 *   5. Retention policy with lock & event-based hold
 */

/* ============================================================
   Utilities
   ============================================================ */
function formatBytes(bytes, decimals = 2) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024, sizes = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}
function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return 'None';
  const d = Math.floor(seconds / 86400);
  if (d >= 365) return `${Math.floor(d / 365)}y ${d % 365}d`;
  if (d > 0) return `${d}d`;
  const h = Math.floor(seconds / 3600);
  return h > 0 ? `${h}h` : `${seconds}s`;
}
function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}
function escHtml(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}
function shortName(name, max = 50) {
  return name.length > max ? '…' + name.slice(-max) : name;
}

/* ============================================================
   JWT / Crypto
   ============================================================ */
async function createSignedJWT(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/devstorage.full_control', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 };
  const enc = (o) => btoa(JSON.stringify(o)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  const unsigned = `${enc(header)}.${enc(payload)}`;
  const pemBody = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
  const binaryKey = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey('pkcs8', binaryKey.buffer, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(unsigned));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
  return `${unsigned}.${sigB64}`;
}

/* ============================================================
   GCS API
   ============================================================ */
const GCSApi = {
  accessToken: null,
  projectId: null,

  async authenticate(sa) {
    const jwt = await createSignedJWT(sa);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${jwt}`,
    });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error_description || 'Auth failed'); }
    const data = await res.json();
    this.accessToken = data.access_token;
    this.projectId = sa.project_id;
  },

  async _fetch(url, opts = {}) {
    const headers = { Authorization: `Bearer ${this.accessToken}`, ...(opts.headers || {}) };
    const res = await fetch(url, { ...opts, headers });
    if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error?.message || `API ${res.status}`); }
    if (res.status === 204) return null;
    return res.json();
  },

  async listBuckets() {
    const d = await this._fetch(`https://storage.googleapis.com/storage/v1/b?project=${this.projectId}&projection=full`);
    return d.items || [];
  },

  async getBucket(name) {
    return this._fetch(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(name)}?projection=full`);
  },

  async listObjects(bucket, { pageToken, versions = false, prefix = '', delimiter = '' } = {}) {
    let url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o?maxResults=500&projection=full`;
    if (versions) url += '&versions=true';
    if (prefix) url += `&prefix=${encodeURIComponent(prefix)}`;
    if (delimiter) url += `&delimiter=${encodeURIComponent(delimiter)}`;
    if (pageToken) url += `&pageToken=${encodeURIComponent(pageToken)}`;
    return this._fetch(url);
  },

  async deleteObject(bucket, object, generation) {
    let url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(object)}`;
    if (generation) url += `?generation=${generation}`;
    await this._fetch(url, { method: 'DELETE' });
  },

  /**
   * Batch delete up to 100 objects in a single HTTP request using GCS batch API.
   * items = [{ name, generation }]
   * Returns { ok: number, failed: number, errorMsg: string|null }
   */
  async batchDelete(bucket, items) {
    if (items.length === 0) return { ok: 0, failed: 0, errorMsg: null };
    const boundary = 'b_' + Math.random().toString(36).slice(2);
    let body = '';
    items.forEach((item, i) => {
      let path = `/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(item.name)}`;
      if (item.generation) path += `?generation=${item.generation}`;
      body += `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item${i}>\r\n\r\nDELETE ${path} HTTP/1.1\r\nHost: storage.googleapis.com\r\nAuthorization: Bearer ${this.accessToken}\r\n\r\n`;
    });
    body += `--${boundary}--`;

    let res;
    try {
      res = await fetch('https://storage.googleapis.com/batch/storage/v1', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          'Content-Type': `multipart/mixed; boundary=${boundary}`,
        },
        body,
      });
    } catch (networkErr) {
      console.error('[BatchDelete] Network error:', networkErr);
      // Fall back to individual deletes
      let ok = 0, failed = 0, errorMsg = null;
      for (const item of items) {
        try { await this.deleteObject(bucket, item.name, item.generation); ok++; }
        catch (e) { failed++; if (!errorMsg) errorMsg = e.message; }
      }
      return { ok, failed, errorMsg };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error(`[BatchDelete] Batch endpoint returned ${res.status}:`, errText);
      // Entire batch request failed — fall back to individual deletes
      let ok = 0, failed = 0, errorMsg = null;
      for (const item of items) {
        try { await this.deleteObject(bucket, item.name, item.generation); ok++; }
        catch (e) { failed++; if (!errorMsg) errorMsg = e.message; }
      }
      return { ok, failed, errorMsg };
    }

    // Parse the multipart response using the response's own boundary
    const contentType = res.headers.get('Content-Type') || '';
    const respBoundaryMatch = contentType.match(/boundary=(.+)/i);
    const respText = await res.text();

    if (!respBoundaryMatch) {
      console.warn('[BatchDelete] No boundary in response Content-Type, raw response:', respText.slice(0, 500));
      const matches = [...respText.matchAll(/HTTP\/\d\.\d (\d+)/g)];
      let ok = 0, failed = 0;
      for (const m of matches) { parseInt(m[1], 10) < 300 ? ok++ : failed++; }
      // Try to extract an error message
      let errorMsg = null;
      const msgMatch = respText.match(/"message"\s*:\s*"([^"]+)"/);
      if (msgMatch) errorMsg = msgMatch[1];
      return { ok: ok || items.length, failed, errorMsg };
    }

    const respBoundary = respBoundaryMatch[1].trim();
    const parts = respText.split('--' + respBoundary).slice(1, -1);
    let ok = 0, failed = 0, errorMsg = null;
    for (const part of parts) {
      const statusMatch = part.match(/HTTP\/\d\.\d (\d+)/);
      if (statusMatch) {
        const code = parseInt(statusMatch[1], 10);
        if (code < 300) { ok++; }
        else {
          failed++;
          if (!errorMsg) {
            // Extract the GCS error message from the sub-response JSON body
            const msgMatch = part.match(/"message"\s*:\s*"([^"]+)"/);
            errorMsg = msgMatch ? `HTTP ${code}: ${msgMatch[1]}` : `HTTP ${code}`;
          }
        }
      }
    }
    if (failed > 0) console.warn(`[BatchDelete] ${failed}/${items.length} failed. First error: ${errorMsg}. Response:\n`, respText.slice(0, 2000));
    return { ok, failed, errorMsg };
  },

  async updateRetentionPolicy(bucket, seconds) {
    const body = seconds > 0 ? { retentionPolicy: { retentionPeriod: String(seconds) } } : { retentionPolicy: null };
    return this._fetch(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}?projection=full`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  },

  async lockRetentionPolicy(bucket, metageneration) {
    return this._fetch(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}/lockRetentionPolicy?ifMetagenerationMatch=${metageneration}`,
      { method: 'POST' });
  },

  async updateDefaultEventBasedHold(bucket, enabled) {
    return this._fetch(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}?projection=full`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ defaultEventBasedHold: enabled }) });
  },

  /** Get lifecycle rules for a bucket */
  async getLifecycle(bucket) {
    const b = await this.getBucket(bucket);
    return b.lifecycle?.rule || [];
  },

  /** Set lifecycle rules for a bucket (replaces all rules) */
  async setLifecycle(bucket, rules) {
    return this._fetch(
      `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(bucket)}?projection=full`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lifecycle: { rule: rules } }) });
  },
};

/* ============================================================
   Donut Chart
   ============================================================ */
function drawDonut(canvasId, segments, centerText) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  const cx = w / 2, cy = h / 2 - 12;
  const outerR = Math.min(cx, cy) - 10, innerR = outerR * 0.62;
  const total = segments.reduce((s, seg) => s + seg.value, 0);
  if (total === 0) {
    ctx.beginPath(); ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2, true); ctx.fillStyle = '#e8e8e8'; ctx.fill();
    ctx.fillStyle = '#999'; ctx.font = '600 12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('No data', cx, cy); return;
  }
  let sa = -Math.PI / 2;
  segments.forEach(seg => {
    const sl = (seg.value / total) * Math.PI * 2;
    ctx.beginPath(); ctx.arc(cx, cy, outerR, sa, sa + sl); ctx.arc(cx, cy, innerR, sa + sl, sa, true);
    ctx.closePath(); ctx.fillStyle = seg.color; ctx.fill(); sa += sl;
  });
  if (centerText) {
    ctx.fillStyle = '#202124'; ctx.font = '700 15px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(centerText, cx, cy - 6); ctx.font = '400 10px sans-serif'; ctx.fillStyle = '#5f6368'; ctx.fillText('Total', cx, cy + 9);
  }
  let ly = h - 6;
  ctx.font = '500 10px sans-serif';
  [...segments].reverse().forEach(seg => {
    const lbl = `${seg.label}: ${formatBytes(seg.value)}`;
    const tw = ctx.measureText(lbl).width;
    ctx.fillStyle = seg.color; ctx.fillRect(cx - tw / 2 - 10, ly - 5, 8, 8);
    ctx.fillStyle = '#5f6368'; ctx.fillText(lbl, cx - tw / 2 + 2, ly + 2); ly -= 16;
  });
}

/* ============================================================
   App
   ============================================================ */
const App = {
  currentView: 'auth',
  serviceAccount: null,
  bucketsData: [],
  objectsCache: {},
  currentBucket: null,

  navigate(view) {
    if (view !== 'auth' && view !== 'loading' && !GCSApi.accessToken) return;
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
    document.getElementById(`view-${view}`)?.classList.remove('hidden');
    document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
    document.querySelector(`.nav-item[data-view="${view}"]`)?.classList.add('active');
    this.currentView = view;
    if (view === 'dashboard') this.dashboard.render();
    if (view === 'buckets') this.buckets.render();
    if (view === 'jobs') this.jobs.render();
  },

  showSecurityInfo() {
    App.modal.show('Security', `<p>Credentials are processed <strong>entirely in the browser</strong>.</p>
      <ul style="padding-left:16px;color:var(--text-secondary);font-size:.83rem;line-height:1.7;margin-top:8px">
        <li>Held in JS memory only</li><li>No cookies/storage</li><li>Token expires in 1h</li><li>Closing tab clears all</li>
      </ul>`, null);
    document.getElementById('modal-confirm').style.display = 'none';
  },

  /* ==================== Auth ==================== */
  auth: {
    activeTab: 'upload',
    fileContent: null,
    switchTab(tab) {
      document.querySelectorAll('.auth-tab-content').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.getElementById(`auth-tab-${tab}`).classList.add('active');
      document.querySelectorAll('.tab')[tab === 'upload' ? 0 : 1].classList.add('active');
      this.activeTab = tab;
    },
    async authenticate() {
      const errEl = document.getElementById('auth-error'), sucEl = document.getElementById('auth-success');
      errEl.classList.add('hidden'); sucEl.classList.add('hidden');
      let jsonText = this.activeTab === 'upload' ? this.fileContent : document.getElementById('json-input').value.trim();
      if (!jsonText) { errEl.textContent = this.activeTab === 'upload' ? 'Select a key.json file.' : 'Paste your JSON key.'; errEl.classList.remove('hidden'); return; }
      let sa;
      try { sa = JSON.parse(jsonText); } catch { errEl.textContent = 'Invalid JSON.'; errEl.classList.remove('hidden'); return; }
      if (sa.type !== 'service_account' || !sa.private_key || !sa.client_email || !sa.project_id) {
        errEl.textContent = 'Invalid service account key.'; errEl.classList.remove('hidden'); return;
      }
      const btn = document.getElementById('auth-submit');
      btn.querySelector('.btn-text').classList.add('hidden'); btn.querySelector('.btn-loader').classList.remove('hidden'); btn.disabled = true;
      try {
        await GCSApi.authenticate(sa);
        App.serviceAccount = sa;
        sucEl.textContent = `Authenticated as ${sa.client_email}`; sucEl.classList.remove('hidden');
        document.getElementById('project-id').textContent = sa.project_id;
        document.getElementById('project-info').classList.remove('hidden');
        document.getElementById('logout-btn').style.display = '';
        await App.data.refresh();
        App.toast('Authenticated', 'success');
      } catch (e) { errEl.textContent = `Failed: ${e.message}`; errEl.classList.remove('hidden'); }
      finally { btn.querySelector('.btn-text').classList.remove('hidden'); btn.querySelector('.btn-loader').classList.add('hidden'); btn.disabled = false; }
    },
    logout() {
      GCSApi.accessToken = null; GCSApi.projectId = null;
      App.serviceAccount = null; App.bucketsData = []; App.objectsCache = {};
      document.getElementById('project-info').classList.add('hidden');
      document.getElementById('logout-btn').style.display = 'none';
      App.navigate('auth'); App.toast('Signed out', 'info');
    },
  },

  /* ==================== Data (with live progress) ==================== */
  data: {
    async refresh() {
      App.navigate('loading');
      const subtitleEl = document.getElementById('progress-subtitle');
      const overallFill = document.getElementById('progress-overall-fill');
      const overallText = document.getElementById('progress-overall-text');
      const tbody = document.getElementById('progress-tbody');
      subtitleEl.textContent = 'Fetching bucket list...';
      overallFill.style.width = '0%';
      overallText.textContent = '';
      tbody.innerHTML = '';

      let buckets;
      try { buckets = await GCSApi.listBuckets(); } catch (e) { App.toast(`Failed: ${e.message}`, 'error'); App.navigate('auth'); return; }

      const total = buckets.length;
      subtitleEl.textContent = `Scanning ${total} bucket${total !== 1 ? 's' : ''} in parallel...`;
      overallText.textContent = `0 / ${total} buckets`;

      const progressState = buckets.map(b => ({ name: b.name, status: 'queued', objectCount: 0, totalSize: 0, liveSize: 0, noncurrentSize: 0, noncurrentCount: 0 }));

      function renderProgressTable() {
        tbody.innerHTML = progressState.map(ps => {
          let statusHtml;
          if (ps.status === 'queued') statusHtml = '<span class="status-queued">Queued</span>';
          else if (ps.status === 'scanning') statusHtml = '<span class="status-scanning pulse">Scanning...</span>';
          else if (ps.status === 'done') statusHtml = '<span class="status-done">✓ Done</span>';
          else statusHtml = '<span class="status-error">✗ Error</span>';
          return `<tr><td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(ps.name)}">${escHtml(ps.name)}</td><td>${statusHtml}</td><td style="font-variant-numeric:tabular-nums">${ps.objectCount.toLocaleString()}</td><td style="font-variant-numeric:tabular-nums">${formatBytes(ps.totalSize)}</td></tr>`;
        }).join('');
      }
      renderProgressTable();

      let completed = 0;
      function tick() {
        const pct = total > 0 ? (completed / total * 100).toFixed(0) : 0;
        overallFill.style.width = `${pct}%`;
        overallText.textContent = `${completed} / ${total} buckets`;
        renderProgressTable();
      }

      const CONCURRENCY = 6;
      const queue = [...progressState.keys()];
      const results = buckets.map(b => ({ ...b, totalSize: 0, liveSize: 0, noncurrentSize: 0, objectCount: 0, noncurrentCount: 0 }));

      async function worker() {
        while (queue.length > 0) {
          const idx = queue.shift();
          const ps = progressState[idx];
          ps.status = 'scanning'; tick();
          try {
            let pageToken = null;
            do {
              const res = await GCSApi.listObjects(ps.name, { pageToken, versions: true });
              for (const obj of (res.items || [])) {
                const size = parseInt(obj.size || '0', 10);
                ps.totalSize += size; ps.objectCount++;
                if (obj.timeDeleted) { ps.noncurrentSize += size; ps.noncurrentCount++; }
                else { ps.liveSize += size; }
              }
              pageToken = res.nextPageToken; tick();
            } while (pageToken);
            ps.status = 'done'; results[idx] = { ...buckets[idx], ...ps };
          } catch { ps.status = 'error'; }
          completed++; tick();
        }
      }

      const workers = [];
      for (let i = 0; i < Math.min(CONCURRENCY, total); i++) workers.push(worker());
      await Promise.all(workers);

      App.bucketsData = results;
      App.objectsCache = {};
      subtitleEl.textContent = `Done — ${total} buckets loaded`;
      setTimeout(() => App.navigate('dashboard'), 600);
    },
  },

  /* ==================== Dashboard ==================== */
  dashboard: {
    render() {
      const b = App.bucketsData;
      const totalStorage = b.reduce((s, x) => s + (x.totalSize || 0), 0);
      const totalLive = b.reduce((s, x) => s + (x.liveSize || 0), 0);
      const totalNc = b.reduce((s, x) => s + (x.noncurrentSize || 0), 0);
      document.getElementById('stat-total-buckets').textContent = b.length;
      document.getElementById('stat-total-storage').textContent = formatBytes(totalStorage);
      document.getElementById('stat-live-storage').textContent = formatBytes(totalLive);
      document.getElementById('stat-nc-storage').textContent = formatBytes(totalNc);
      document.getElementById('stat-retention').textContent = `${b.filter(x => x.retentionPolicy).length}`;
      drawDonut('storage-chart', [
        { label: 'Live', value: totalLive, color: '#4285f4' },
        { label: 'Non-current', value: totalNc, color: '#f9ab00' },
      ], formatBytes(totalStorage));
      const sorted = [...b].sort((a, c) => (c.totalSize || 0) - (a.totalSize || 0)).slice(0, 8);
      const max = sorted[0]?.totalSize || 1;
      document.getElementById('top-buckets-bars').innerHTML = sorted.length === 0
        ? '<p style="color:var(--text-tertiary);text-align:center;padding:16px">No data</p>'
        : sorted.map(x => `<div class="top-bar-item"><div class="top-bar-label"><span class="name" title="${escHtml(x.name)}">${escHtml(x.name)}</span><span class="size">${formatBytes(x.totalSize)}</span></div><div class="top-bar-track"><div class="top-bar-fill" style="width:${((x.totalSize || 0) / max * 100).toFixed(1)}%"></div></div></div>`).join('');
    },
  },

  /* ==================== Buckets (table view) ==================== */
  buckets: {
    page: 1, perPage: 20,
    filter() { this.page = 1; this.render(); },
    render() {
      const q = (document.getElementById('bucket-search')?.value || '').toLowerCase();
      let list = App.bucketsData;
      if (q) list = list.filter(b => b.name.toLowerCase().includes(q));
      const total = list.length;
      const pages = Math.max(1, Math.ceil(total / this.perPage));
      if (this.page > pages) this.page = pages;
      const start = (this.page - 1) * this.perPage;
      const page = list.slice(start, start + this.perPage);
      document.getElementById('bucket-count').textContent = `${total} bucket${total !== 1 ? 's' : ''}`;
      const empty = document.getElementById('buckets-empty');
      const tbody = document.getElementById('buckets-tbody');
      if (page.length === 0) { tbody.innerHTML = ''; empty.classList.remove('hidden'); }
      else {
        empty.classList.add('hidden');
        tbody.innerHTML = page.map(b => {
          const t = b.totalSize || 0;
          const lP = t > 0 ? (b.liveSize / t * 100).toFixed(0) : 0;
          const nP = t > 0 ? (b.noncurrentSize / t * 100).toFixed(0) : 0;
          const ret = b.retentionPolicy
            ? `<span class="retention-badge active">${formatDuration(b.retentionPolicy.retentionPeriod)}</span>`
            : `<span class="retention-badge none">None</span>`;
          const lcRules = b.lifecycle?.rule || [];
          let lcHtml;
          if (lcRules.length === 0) {
            lcHtml = '<span class="retention-badge none">None</span>';
          } else {
            const actions = lcRules.map(r => r.action?.type || '?');
            const delCount = actions.filter(a => a === 'Delete').length;
            const scCount = actions.filter(a => a === 'SetStorageClass').length;
            const parts = [];
            if (delCount) parts.push(`${delCount} Delete`);
            if (scCount) parts.push(`${scCount} SetClass`);
            const otherCount = lcRules.length - delCount - scCount;
            if (otherCount > 0) parts.push(`${otherCount} Other`);
            lcHtml = `<span class="retention-badge active" title="${escHtml(parts.join(', '))}">${lcRules.length} rule${lcRules.length > 1 ? 's' : ''}</span>`;
          }
          return `<tr class="clickable" onclick="App.bucketDetail.open('${escHtml(b.name)}')">
            <td title="${escHtml(b.name)}" style="font-weight:600;max-width:240px;overflow:hidden;text-overflow:ellipsis">${escHtml(b.name)}</td>
            <td class="col-num">${formatBytes(t)}</td>
            <td class="col-num">${formatBytes(b.liveSize)}</td>
            <td class="col-num">${formatBytes(b.noncurrentSize)}</td>
            <td class="col-num">${(b.objectCount || 0).toLocaleString()}</td>
            <td>${ret}</td>
            <td>${lcHtml}</td>
            <td><div class="mini-bar"><div class="live" style="width:${lP}%"></div><div class="noncurrent" style="width:${nP}%"></div></div></td>
          </tr>`;
        }).join('');
      }
      const pagEl = document.getElementById('bucket-pagination');
      if (pages <= 1) { pagEl.innerHTML = ''; return; }
      let h = '';
      for (let i = 1; i <= pages; i++) h += `<button class="${i === this.page ? 'active' : ''}" onclick="App.buckets.page=${i};App.buckets.render()">${i}</button>`;
      pagEl.innerHTML = h;
    },
  },

  /* ==================== Jobs Monitor ==================== */
  jobs: {
    _jobs: [],  // { id, title, bucket, type, status, scanned, deleted, failed, total, startTime, endTime, cancelled }
    _nextId: 1,
    _renderTimer: null,

    /** Create a new background job, returns the job object */
    create(title, bucket, type) {
      const job = {
        id: this._nextId++,
        title, bucket, type,
        status: 'running',  // running | completed | failed | cancelled
        scanned: 0,
        deleted: 0,
        failed: 0,
        total: 0,       // set once scan is done or updated during pipeline
        scanning: true,
        startTime: Date.now(),
        endTime: null,
        cancelled: false,
      };
      this._jobs.unshift(job);
      this._updateBadge();
      this._startAutoRender();
      return job;
    },

    /** Update badge on sidebar */
    _updateBadge() {
      const running = this._jobs.filter(j => j.status === 'running').length;
      const badge = document.getElementById('jobs-badge');
      if (running > 0) { badge.textContent = running; badge.classList.remove('hidden'); }
      else { badge.classList.add('hidden'); }
    },

    /** Auto-render while jobs are running */
    _startAutoRender() {
      if (this._renderTimer) return;
      this._renderTimer = setInterval(() => {
        if (App.currentView === 'jobs') this.render();
        this._updateBadge();
        if (!this._jobs.some(j => j.status === 'running')) {
          clearInterval(this._renderTimer);
          this._renderTimer = null;
        }
      }, 500);
    },

    clearCompleted() {
      this._jobs = this._jobs.filter(j => j.status === 'running');
      this.render();
    },

    cancelJob(id) {
      const job = this._jobs.find(j => j.id === id);
      if (job && job.status === 'running') {
        job.cancelled = true;
        job.status = 'cancelled';
        job.endTime = Date.now();
      }
      this.render();
    },

    render() {
      const listEl = document.getElementById('jobs-list');
      const emptyEl = document.getElementById('jobs-empty');
      if (this._jobs.length === 0) { listEl.innerHTML = ''; emptyEl.classList.remove('hidden'); return; }
      emptyEl.classList.add('hidden');

      listEl.innerHTML = this._jobs.map(j => {
        const processed = j.deleted + j.failed;
        const total = j.total || Math.max(processed, j.scanned);
        const pct = total > 0 ? Math.min(100, (processed / total * 100)).toFixed(0) : 0;
        const elapsed = ((j.endTime || Date.now()) - j.startTime) / 1000;
        const elapsedStr = elapsed < 60 ? `${elapsed.toFixed(0)}s` : `${(elapsed / 60).toFixed(1)}m`;
        const fillClass = j.failed > 0 ? 'error' : '';

        let statusLabel;
        if (j.status === 'running' && j.scanning) statusLabel = 'Scanning & Deleting';
        else if (j.status === 'running') statusLabel = 'Deleting';
        else statusLabel = j.status.charAt(0).toUpperCase() + j.status.slice(1);

        return `<div class="job-card">
          <div class="job-card-header">
            <h4>${escHtml(j.title)}</h4>
            <span class="job-status ${j.status}">${statusLabel}</span>
          </div>
          <div class="job-progress-bar"><div class="job-progress-fill ${fillClass}" style="width:${pct}%"></div></div>
          <div class="job-details">
            <span class="job-stat">Scanned: <strong>${j.scanned.toLocaleString()}</strong></span>
            <span class="job-stat">Deleted: <strong>${j.deleted.toLocaleString()}</strong></span>
            ${j.failed > 0 ? `<span class="job-stat" style="color:var(--danger)">Failed: <strong>${j.failed.toLocaleString()}</strong></span>` : ''}
            <span class="job-stat">Time: ${elapsedStr}</span>
          </div>
          ${j.errorMsg ? `<div style="margin-top:6px;padding:6px 10px;background:var(--danger-light);border-radius:var(--radius-sm);font-size:.78rem;color:var(--danger)"><strong>Error:</strong> ${escHtml(j.errorMsg)}</div>` : ''}
          ${j.status === 'running' ? `<div class="job-actions"><button class="btn btn-danger btn-sm" onclick="App.jobs.cancelJob(${j.id})">Cancel</button></div>` : ''}
        </div>`;
      }).join('');
    },
  },

  /* ==================== Bucket Detail (folder-level) ==================== */
  bucketDetail: {
    bucketName: null,
    currentPrefix: '',
    items: [],
    filtered: [],
    sorted: [],
    selectedIds: new Set(),
    sortField: 'name',
    sortDir: 'asc',
    page: 1,
    perPage: 50,

    async open(name, prefix = '') {
      this.bucketName = name;
      this.currentPrefix = prefix;
      this.selectedIds.clear();
      this.sortField = 'name';
      this.sortDir = 'asc';
      this.page = 1;
      App.currentBucket = name;

      App.navigate('bucket-detail');
      document.getElementById('detail-bucket-name').textContent = name;
      this.renderBreadcrumb();

      const bData = App.bucketsData.find(b => b.name === name);
      if (bData) {
        document.getElementById('detail-total-size').textContent = formatBytes(bData.totalSize);
        document.getElementById('detail-live-size').textContent = formatBytes(bData.liveSize);
        document.getElementById('detail-noncurrent-size').textContent = formatBytes(bData.noncurrentSize);
        const ret = bData.retentionPolicy;
        document.getElementById('detail-retention').textContent = ret ? formatDuration(ret.retentionPeriod) : 'None';
        const t = bData.totalSize || 1;
        document.getElementById('detail-live-bar').style.width = `${(bData.liveSize / t * 100).toFixed(1)}%`;
        document.getElementById('detail-noncurrent-bar').style.width = `${(bData.noncurrentSize / t * 100).toFixed(1)}%`;
      }

      document.getElementById('objects-loading').classList.remove('hidden');
      document.getElementById('objects-table').classList.add('hidden');

      try {
        let allItems = [];
        let allPrefixes = new Set();
        let pageToken = null;
        do {
          const res = await GCSApi.listObjects(name, { pageToken, versions: false, prefix, delimiter: '/' });
          if (res.prefixes) res.prefixes.forEach(p => allPrefixes.add(p));
          if (res.items) allItems = allItems.concat(res.items);
          pageToken = res.nextPageToken;
        } while (pageToken);

        this.items = [];
        for (const p of allPrefixes) {
          const displayName = p.slice(prefix.length);
          this.items.push({ name: displayName, fullPath: p, size: 0, status: 'folder', updated: '', generation: '', isFolder: true });
        }
        for (const obj of allItems) {
          const displayName = obj.name.slice(prefix.length);
          if (!displayName || displayName.endsWith('/')) continue;
          this.items.push({ name: displayName, fullPath: obj.name, size: parseInt(obj.size || '0', 10), status: obj.timeDeleted ? 'noncurrent' : 'live', updated: obj.updated || obj.timeCreated || '', generation: obj.generation || '', isFolder: false });
        }

        // Also fetch versioned objects for noncurrent
        pageToken = null;
        do {
          const res = await GCSApi.listObjects(name, { pageToken, versions: true, prefix, delimiter: '/' });
          if (res.items) {
            for (const obj of res.items) {
              if (obj.timeDeleted) {
                const displayName = obj.name.slice(prefix.length);
                if (!displayName || displayName.endsWith('/')) continue;
                const exists = this.items.find(i => i.fullPath === obj.name && i.generation === obj.generation);
                if (!exists) {
                  this.items.push({ name: displayName, fullPath: obj.name, size: parseInt(obj.size || '0', 10), status: 'noncurrent', updated: obj.updated || obj.timeCreated || '', generation: obj.generation || '', isFolder: false });
                }
              }
            }
          }
          pageToken = res.nextPageToken;
        } while (pageToken);

        this.filterObjects();
      } catch (e) { App.toast(`Error: ${e.message}`, 'error'); }
      finally {
        document.getElementById('objects-loading').classList.add('hidden');
        document.getElementById('objects-table').classList.remove('hidden');
      }
    },

    renderBreadcrumb() {
      const el = document.getElementById('detail-breadcrumb');
      const parts = this.currentPrefix.split('/').filter(Boolean);
      let html = `<a onclick="App.bucketDetail.open('${escHtml(this.bucketName)}', '')">${escHtml(this.bucketName)}</a>`;
      let path = '';
      for (const part of parts) {
        path += part + '/';
        const p = path;
        html += `<span class="sep">/</span><a onclick="App.bucketDetail.open('${escHtml(this.bucketName)}', '${escHtml(p)}')">${escHtml(part)}</a>`;
      }
      el.innerHTML = html;
    },

    goUp() {
      if (this.currentPrefix) {
        const parts = this.currentPrefix.split('/').filter(Boolean);
        parts.pop();
        this.open(this.bucketName, parts.length > 0 ? parts.join('/') + '/' : '');
      } else { App.navigate('buckets'); }
    },

    filterObjects() {
      const q = (document.getElementById('object-search')?.value || '').toLowerCase();
      const sf = document.getElementById('object-status-filter')?.value || 'all';
      this.page = 1;
      this.filtered = this.items.filter(o => {
        if (q && !o.name.toLowerCase().includes(q)) return false;
        if (sf === 'folder' && !o.isFolder) return false;
        if (sf === 'live' && o.status !== 'live') return false;
        if (sf === 'noncurrent' && o.status !== 'noncurrent') return false;
        return true;
      });
      this.applySort();
    },

    sort(field) {
      if (this.sortField === field) this.sortDir = this.sortDir === 'asc' ? 'desc' : 'asc';
      else { this.sortField = field; this.sortDir = 'asc'; }
      this.applySort();
    },

    applySort() {
      const f = this.sortField, dir = this.sortDir === 'asc' ? 1 : -1;
      this.sorted = [...this.filtered].sort((a, b) => {
        if (a.isFolder && !b.isFolder) return -1;
        if (!a.isFolder && b.isFolder) return 1;
        if (f === 'name') return a.name.localeCompare(b.name) * dir;
        if (f === 'size') return (a.size - b.size) * dir;
        if (f === 'updated') return ((a.updated || '') < (b.updated || '') ? -1 : 1) * dir;
        return 0;
      });
      this.renderTable();
    },

    renderTable() {
      const total = this.sorted.length;
      const pages = Math.max(1, Math.ceil(total / this.perPage));
      if (this.page > pages) this.page = pages;
      const start = (this.page - 1) * this.perPage;
      const pageItems = this.sorted.slice(start, start + this.perPage);
      document.getElementById('object-count').textContent = `${total} item${total !== 1 ? 's' : ''}`;
      const tbody = document.getElementById('objects-tbody');
      const emptyEl = document.getElementById('objects-empty');
      if (pageItems.length === 0) { tbody.innerHTML = ''; emptyEl.classList.remove('hidden'); }
      else {
        emptyEl.classList.add('hidden');
        const folderSvg = '<svg class="folder-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
        const fileSvg = '<svg class="file-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M13 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><polyline points="13 2 13 9 20 9"/></svg>';
        tbody.innerHTML = pageItems.map(o => {
          const id = `${o.fullPath}|${o.generation}`;
          const checked = this.selectedIds.has(id) ? 'checked' : '';
          const selected = this.selectedIds.has(id) ? 'selected' : '';
          const icon = o.isFolder ? folderSvg : fileSvg;
          const badge = o.isFolder ? '<span class="status-badge folder">folder</span>' : `<span class="status-badge ${o.status}">${o.status}</span>`;
          const clickAttr = o.isFolder ? `onclick="App.bucketDetail.open('${escHtml(this.bucketName)}', '${escHtml(o.fullPath)}')" style="cursor:pointer"` : '';
          return `<tr class="${selected} ${o.isFolder ? 'clickable' : ''}">
            <td class="col-check">${o.isFolder ? '' : `<input type="checkbox" ${checked} onchange="App.bucketDetail.toggleSelect('${id.replace(/'/g, "\\'")}')">`}</td>
            <td ${clickAttr} title="${escHtml(o.fullPath)}">${icon}${escHtml(o.name)}</td>
            <td>${o.isFolder ? '—' : formatBytes(o.size)}</td>
            <td>${badge}</td>
            <td>${o.isFolder ? '' : formatDate(o.updated)}</td>
          </tr>`;
        }).join('');
      }
      const fileItems = pageItems.filter(o => !o.isFolder);
      const allIds = fileItems.map(o => `${o.fullPath}|${o.generation}`);
      document.getElementById('select-all-objects').checked = allIds.length > 0 && allIds.every(id => this.selectedIds.has(id));
      this.updateSelectedUI();
      // Pagination
      const pagEl = document.getElementById('objects-pagination');
      if (pages <= 1) { pagEl.innerHTML = ''; return; }
      let h = '';
      const maxB = 7; let sp = Math.max(1, this.page - 3), ep = Math.min(pages, sp + maxB - 1);
      if (ep - sp < maxB - 1) sp = Math.max(1, ep - maxB + 1);
      if (sp > 1) h += `<button onclick="App.bucketDetail.page=1;App.bucketDetail.renderTable()">1</button>`;
      if (sp > 2) h += `<button disabled>…</button>`;
      for (let i = sp; i <= ep; i++) h += `<button class="${i === this.page ? 'active' : ''}" onclick="App.bucketDetail.page=${i};App.bucketDetail.renderTable()">${i}</button>`;
      if (ep < pages - 1) h += `<button disabled>…</button>`;
      if (ep < pages) h += `<button onclick="App.bucketDetail.page=${pages};App.bucketDetail.renderTable()">${pages}</button>`;
      pagEl.innerHTML = h;
    },

    toggleSelect(id) { if (this.selectedIds.has(id)) this.selectedIds.delete(id); else this.selectedIds.add(id); this.renderTable(); },
    toggleSelectAll() {
      const start = (this.page - 1) * this.perPage;
      const pageItems = this.sorted.slice(start, start + this.perPage).filter(o => !o.isFolder);
      const allIds = pageItems.map(o => `${o.fullPath}|${o.generation}`);
      const all = allIds.every(id => this.selectedIds.has(id));
      if (all) allIds.forEach(id => this.selectedIds.delete(id));
      else allIds.forEach(id => this.selectedIds.add(id));
      this.renderTable();
    },
    updateSelectedUI() {
      const c = this.selectedIds.size;
      document.getElementById('selected-count').textContent = c;
      document.getElementById('delete-selected-btn').classList.toggle('hidden', c === 0);
    },

    /* ---------- Delete operations (background pipeline) ---------- */

    deleteSelected() {
      const c = this.selectedIds.size;
      if (!c) return;
      App.modal.show(`Delete ${c} Object${c > 1 ? 's' : ''}`,
        `<div class="warning-box" style="margin-bottom:12px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span><strong>Permanent</strong> deletion.</span></div>
         <p>Type <strong>DELETE</strong>:</p><input type="text" id="confirm-delete-input" class="confirm-input" placeholder="DELETE">`,
        async () => {
          if (document.getElementById('confirm-delete-input')?.value !== 'DELETE') { App.toast('Type DELETE', 'error'); return; }
          App.modal.close();
          const ids = [...this.selectedIds];
          this.selectedIds.clear(); this.renderTable();
          // Run as background job
          const job = App.jobs.create(`Delete ${ids.length} selected objects`, this.bucketName, 'delete-selected');
          job.total = ids.length; job.scanning = false;
          this._runDeletePipeline(job, null, ids);
        });
    },

    deleteLiveObjects() {
      App.modal.show('Delete ALL Live Objects in Bucket',
        `<div class="warning-box" style="margin-bottom:12px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span>This will scan and delete <strong>ALL live objects across all folders</strong> in <strong>${escHtml(this.bucketName)}</strong>.</span></div>
         <p>Type bucket name <strong>${escHtml(this.bucketName)}</strong> to confirm:</p><input type="text" id="confirm-delete-input" class="confirm-input">`,
        async () => {
          if (document.getElementById('confirm-delete-input')?.value !== this.bucketName) { App.toast('Name mismatch', 'error'); return; }
          App.modal.close();
          const job = App.jobs.create(`Delete live objects — ${this.bucketName}`, this.bucketName, 'delete-live');
          App.toast('Job started — check Jobs tab for progress', 'info');
          this._runScanAndDeletePipeline(job, false, o => !o.timeDeleted);
        });
    },

    deleteNoncurrentObjects() {
      App.modal.show('Delete ALL Non-current Objects in Bucket',
        `<div class="warning-box" style="margin-bottom:12px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg><span>This will scan and delete <strong>ALL non-current (versioned/deleted) objects across all folders</strong> in <strong>${escHtml(this.bucketName)}</strong>.</span></div>
         <p>Type <strong>DELETE</strong> to confirm:</p><input type="text" id="confirm-delete-input" class="confirm-input" placeholder="DELETE">`,
        async () => {
          if (document.getElementById('confirm-delete-input')?.value !== 'DELETE') { App.toast('Type DELETE', 'error'); return; }
          App.modal.close();
          const job = App.jobs.create(`Delete non-current objects — ${this.bucketName}`, this.bucketName, 'delete-noncurrent');
          App.toast('Job started — check Jobs tab for progress', 'info');
          // versions=true is REQUIRED to see non-current objects; filter by timeDeleted
          this._runScanAndDeletePipeline(job, true, o => !!o.timeDeleted);
        });
    },

    /**
     * Fire-as-you-scan delete pipeline.
     * Each matching object is deleted immediately with high concurrency (no batching overhead).
     * @param {object} job - the job tracker
     * @param {boolean} versions - whether to use ?versions=true
     * @param {function} filter - filter function on GCS object resources
     */
    async _runScanAndDeletePipeline(job, versions, filter) {
      const bucket = job.bucket;
      const MAX_CONCURRENCY = 80;  // up to 80 deletes in flight at once
      let activeDeletes = [];
      let firstError = null;

      const fireDelete = (name, generation) => {
        const p = GCSApi.deleteObject(bucket, name, generation)
          .then(() => { job.deleted++; })
          .catch(e => {
            job.failed++;
            if (!firstError) firstError = e.message;
          })
          .finally(() => { const idx = activeDeletes.indexOf(p); if (idx >= 0) activeDeletes.splice(idx, 1); });
        activeDeletes.push(p);
      };

      // Scan and delete on the go
      let pageToken = null;
      try {
        do {
          if (job.cancelled) break;
          const res = await GCSApi.listObjects(bucket, { pageToken, versions, prefix: '', delimiter: '' });
          for (const obj of (res.items || [])) {
            if (job.cancelled) break;
            job.scanned++;
            if (filter(obj)) {
              const gen = obj.generation || null;
              // Throttle: wait if we've hit max concurrency
              while (activeDeletes.length >= MAX_CONCURRENCY) {
                await Promise.race(activeDeletes);
              }
              fireDelete(obj.name, gen);
            }
          }
          // Update total estimate as we scan
          job.total = job.scanned;
          pageToken = res.nextPageToken;
        } while (pageToken);
      } catch (e) {
        if (!job.cancelled) App.toast(`Scan error: ${e.message}`, 'error');
      }

      job.scanning = false;

      // Wait for all remaining in-flight deletes
      if (activeDeletes.length > 0) await Promise.all(activeDeletes);

      job.total = job.deleted + job.failed;
      job.endTime = Date.now();
      job.status = job.cancelled ? 'cancelled' : (job.failed > 0 ? 'failed' : 'completed');
      if (firstError) job.errorMsg = firstError;
      App.jobs._updateBadge();
      if (App.currentView === 'jobs') App.jobs.render();

      if (!job.cancelled) {
        const errDetail = firstError ? `\nReason: ${firstError}` : '';
        App.toast(`${job.title}: ${job.deleted} deleted${job.failed ? `, ${job.failed} failed` : ''}${errDetail}`, job.failed ? 'error' : 'success');
        this._refreshBucketStats(bucket);
      }
    },

    /** Delete a pre-known list of object IDs with high concurrency */
    async _runDeletePipeline(job, bucket, ids) {
      const bkt = bucket || job.bucket;
      const MAX_CONCURRENCY = 80;
      let firstError = null;
      let activeDeletes = [];
      const items = ids.map(id => { const [name, gen] = id.split('|'); return { name, generation: gen }; });

      for (const item of items) {
        if (job.cancelled) break;
        while (activeDeletes.length >= MAX_CONCURRENCY) {
          await Promise.race(activeDeletes);
        }
        const p = GCSApi.deleteObject(bkt, item.name, item.generation)
          .then(() => { job.deleted++; })
          .catch(e => { job.failed++; if (!firstError) firstError = e.message; })
          .finally(() => { const idx = activeDeletes.indexOf(p); if (idx >= 0) activeDeletes.splice(idx, 1); });
        activeDeletes.push(p);
      }

      if (activeDeletes.length > 0) await Promise.all(activeDeletes);

      job.endTime = Date.now();
      job.status = job.cancelled ? 'cancelled' : (job.failed > 0 ? 'failed' : 'completed');
      if (firstError) job.errorMsg = firstError;
      App.jobs._updateBadge();
      if (App.currentView === 'jobs') App.jobs.render();
      if (!job.cancelled) {
        const errDetail = firstError ? ` — ${firstError}` : '';
        App.toast(`Deleted ${job.deleted}${job.failed ? `, ${job.failed} failed` : ''}${errDetail}`, job.failed ? 'error' : 'success');
        this._refreshBucketStats(bkt);
        if (App.currentView === 'bucket-detail' && this.bucketName === bkt) {
          this.open(this.bucketName, this.currentPrefix);
        }
      }
    },

    async _refreshBucketStats(bucket) {
      try {
        let ts = 0, ls = 0, ns = 0, oc = 0, nc = 0, pt = null;
        do {
          const r = await GCSApi.listObjects(bucket, { pageToken: pt, versions: true });
          for (const o of (r.items || [])) { const s = parseInt(o.size||'0',10); ts+=s; oc++; if(o.timeDeleted){ns+=s;nc++;}else{ls+=s;} }
          pt = r.nextPageToken;
        } while (pt);
        const idx = App.bucketsData.findIndex(b => b.name === bucket);
        if (idx >= 0) Object.assign(App.bucketsData[idx], { totalSize: ts, liveSize: ls, noncurrentSize: ns, objectCount: oc, noncurrentCount: nc });
      } catch {}
    },

    /* ---------- Retention ---------- */

    editRetention() {
      const bData = App.bucketsData.find(b => b.name === this.bucketName);
      const ret = bData?.retentionPolicy;
      const isLocked = ret?.isLocked;
      const currentSecs = parseInt(ret?.retentionPeriod || '0', 10);
      const hasPolicy = currentSecs > 0;

      let info = '';
      if (hasPolicy) { info = `Current retention: ${formatDuration(currentSecs)} (${currentSecs}s)`; info += isLocked ? ' — 🔒 LOCKED' : ' — Unlocked'; }
      else { info = 'No retention policy currently set.'; }
      if (bData?.defaultEventBasedHold) info += '\nDefault event-based hold: Enabled';
      document.getElementById('retention-current-info').textContent = info;

      const days = Math.floor(currentSecs / 86400);
      const hrs = Math.floor((currentSecs % 86400) / 3600);
      const mins = Math.floor((currentSecs % 3600) / 60);
      document.getElementById('retention-days').value = days || '';
      document.getElementById('retention-hours').value = hrs || '';
      document.getElementById('retention-minutes').value = mins || '';
      this._updateTotalSeconds();

      const lockCb = document.getElementById('retention-lock');
      lockCb.checked = !!isLocked;
      lockCb.disabled = isLocked || !hasPolicy;
      document.getElementById('retention-lock-help').textContent = isLocked ? 'Already locked.' : hasPolicy ? 'Check to permanently lock.' : 'Set duration first.';

      document.getElementById('retention-event-hold').checked = !!bData?.defaultEventBasedHold;

      ['retention-days', 'retention-hours', 'retention-minutes'].forEach(id => {
        document.getElementById(id).oninput = () => this._updateTotalSeconds();
      });

      document.getElementById('retention-modal').classList.remove('hidden');
    },

    _updateTotalSeconds() {
      const d = parseInt(document.getElementById('retention-days').value || '0', 10);
      const h = parseInt(document.getElementById('retention-hours').value || '0', 10);
      const m = parseInt(document.getElementById('retention-minutes').value || '0', 10);
      const total = (d * 86400) + (h * 3600) + (m * 60);
      document.getElementById('retention-total-seconds').textContent = total;
      const lockCb = document.getElementById('retention-lock');
      const bData = App.bucketsData.find(b => b.name === this.bucketName);
      if (!bData?.retentionPolicy?.isLocked) {
        lockCb.disabled = total <= 0;
        if (total <= 0) lockCb.checked = false;
      }
    },

    closeRetentionModal() { document.getElementById('retention-modal').classList.add('hidden'); },

    async saveRetention() {
      const d = parseInt(document.getElementById('retention-days').value || '0', 10);
      const h = parseInt(document.getElementById('retention-hours').value || '0', 10);
      const m = parseInt(document.getElementById('retention-minutes').value || '0', 10);
      const totalSecs = (d * 86400) + (h * 3600) + (m * 60);

      if (totalSecs > 0 && totalSecs < 86400) { App.toast('Minimum retention is 1 day', 'error'); return; }

      const wantLock = document.getElementById('retention-lock').checked;
      const wantEventHold = document.getElementById('retention-event-hold').checked;
      const bData = App.bucketsData.find(b => b.name === this.bucketName);
      const alreadyLocked = bData?.retentionPolicy?.isLocked;
      const currentSecs = parseInt(bData?.retentionPolicy?.retentionPeriod || '0', 10);

      const changes = [];
      if (totalSecs !== currentSecs) changes.push(totalSecs === 0 ? 'Remove retention policy' : `Set retention to <strong>${formatDuration(totalSecs)}</strong>`);
      if (wantLock && !alreadyLocked) changes.push('<strong style="color:var(--danger)">LOCK retention policy (IRREVERSIBLE)</strong>');
      if (wantEventHold !== !!bData?.defaultEventBasedHold) changes.push(wantEventHold ? 'Enable event-based hold' : 'Disable event-based hold');
      if (changes.length === 0) { App.toast('No changes', 'info'); this.closeRetentionModal(); return; }

      this.closeRetentionModal();
      App.modal.show('Confirm Retention Changes',
        `<p>Changes to <strong>${escHtml(this.bucketName)}</strong>:</p>
         <ul style="padding-left:18px;margin:10px 0;line-height:1.8;font-size:.85rem">${changes.map(c => `<li>${c}</li>`).join('')}</ul>`,
        async () => {
          App.modal.close();
          try {
            if (totalSecs !== currentSecs) {
              await GCSApi.updateRetentionPolicy(this.bucketName, totalSecs);
              App.toast(totalSecs === 0 ? 'Retention removed' : `Retention set to ${formatDuration(totalSecs)}`, 'success');
            }
            if (wantLock && !alreadyLocked && totalSecs > 0) {
              const fresh = await GCSApi.getBucket(this.bucketName);
              await GCSApi.lockRetentionPolicy(this.bucketName, fresh.metageneration);
              App.toast('Retention LOCKED', 'success');
            }
            if (wantEventHold !== !!bData?.defaultEventBasedHold) {
              await GCSApi.updateDefaultEventBasedHold(this.bucketName, wantEventHold);
              App.toast(`Event-based hold ${wantEventHold ? 'enabled' : 'disabled'}`, 'success');
            }
            const u = await GCSApi.getBucket(this.bucketName);
            const idx = App.bucketsData.findIndex(b => b.name === this.bucketName);
            if (idx >= 0) { App.bucketsData[idx].retentionPolicy = u.retentionPolicy || null; App.bucketsData[idx].defaultEventBasedHold = u.defaultEventBasedHold || false; }
            this.open(this.bucketName, this.currentPrefix);
          } catch (e) { App.toast(`Failed: ${e.message}`, 'error'); }
        });
    },

    /* ---------- Lifecycle Rules ---------- */
    editLifecycle() {
      App.lifecycle.openModal(this.bucketName);
    },
  },

  /* ==================== Lifecycle Policy Management ==================== */
  lifecycle: {
    _bucket: null,
    _rules: [],

    async openModal(bucket) {
      this._bucket = bucket;
      document.getElementById('lifecycle-modal-title').textContent = `Lifecycle Rules — ${bucket}`;
      document.getElementById('lifecycle-modal-body').innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Loading rules...</p></div>';
      document.getElementById('lifecycle-modal').classList.remove('hidden');

      try {
        this._rules = await GCSApi.getLifecycle(bucket);
        this._renderRulesList();
      } catch (e) {
        document.getElementById('lifecycle-modal-body').innerHTML = `<p style="color:var(--danger)">Error: ${escHtml(e.message)}</p>`;
      }
    },

    closeModal() {
      document.getElementById('lifecycle-modal').classList.add('hidden');
    },

    _renderRulesList() {
      const body = document.getElementById('lifecycle-modal-body');
      if (this._rules.length === 0) {
        body.innerHTML = `<p style="color:var(--text-secondary);margin-bottom:16px">No lifecycle rules configured.</p>
          <button class="btn btn-primary btn-sm" onclick="App.lifecycle._showAddForm()">+ Add Rule</button>`;
        return;
      }

      let html = '<div class="lifecycle-rules-list">';
      this._rules.forEach((rule, idx) => {
        const action = rule.action || {};
        const cond = rule.condition || {};
        const actionType = action.type || 'Delete';
        const actionLabel = actionType === 'SetStorageClass' ? `Set to ${action.storageClass || '?'}` : actionType;

        // Build condition tags
        const tags = [];
        if (cond.age != null) tags.push(`Age ≥ ${cond.age} days`);
        if (cond.createdBefore) tags.push(`Created before ${cond.createdBefore}`);
        if (cond.numNewerVersions != null) tags.push(`${cond.numNewerVersions} newer versions`);
        if (cond.isLive === true) tags.push('Live: Yes');
        if (cond.isLive === false) tags.push('Live: No');
        if (cond.daysSinceNoncurrentTime != null) tags.push(`Days since noncurrent ≥ ${cond.daysSinceNoncurrentTime}`);
        if (cond.noncurrentTimeBefore) tags.push(`Noncurrent before ${cond.noncurrentTimeBefore}`);
        if (cond.daysSinceCustomTime != null) tags.push(`Days since custom time ≥ ${cond.daysSinceCustomTime}`);
        if (cond.customTimeBefore) tags.push(`Custom time before ${cond.customTimeBefore}`);
        if (cond.matchesStorageClass && cond.matchesStorageClass.length) tags.push(`Class: ${cond.matchesStorageClass.join(', ')}`);
        if (cond.matchesPrefix && cond.matchesPrefix.length) tags.push(`Prefix: ${cond.matchesPrefix.join(', ')}`);
        if (cond.matchesSuffix && cond.matchesSuffix.length) tags.push(`Suffix: ${cond.matchesSuffix.join(', ')}`);

        html += `<div class="lc-rule-card">
          <div class="lc-rule-header">
            <strong><span class="lc-cond-tag action-tag">${escHtml(actionLabel)}</span> Rule #${idx + 1}</strong>
            <div>
              <button class="btn btn-ghost btn-sm" onclick="App.lifecycle._showEditForm(${idx})">Edit</button>
              <button class="btn btn-danger btn-sm" onclick="App.lifecycle._deleteRule(${idx})">Delete</button>
            </div>
          </div>
          <div class="lc-rule-conditions">
            ${tags.length > 0 ? tags.map(t => `<span class="lc-cond-tag">${escHtml(t)}</span>`).join('') : '<span style="color:var(--text-tertiary);font-size:.8rem">No conditions (applies to all objects)</span>'}
          </div>
        </div>`;
      });
      html += '</div>';
      html += '<button class="btn btn-primary btn-sm" onclick="App.lifecycle._showAddForm()">+ Add Rule</button>';
      body.innerHTML = html;
    },

    _buildFormHtml(rule = null) {
      const action = rule?.action || {};
      const cond = rule?.condition || {};
      const actionType = action.type || 'Delete';
      const storageClasses = ['STANDARD', 'NEARLINE', 'COLDLINE', 'ARCHIVE'];

      return `
        <div class="lc-form-grid">
          <div class="form-group">
            <label>Action</label>
            <select id="lc-action-type" onchange="App.lifecycle._onActionChange()">
              <option value="Delete" ${actionType === 'Delete' ? 'selected' : ''}>Delete</option>
              <option value="SetStorageClass" ${actionType === 'SetStorageClass' ? 'selected' : ''}>Set Storage Class</option>
              <option value="AbortIncompleteMultipartUpload" ${actionType === 'AbortIncompleteMultipartUpload' ? 'selected' : ''}>Abort Incomplete Multipart Upload</option>
            </select>
          </div>
          <div class="form-group" id="lc-storage-class-group" style="${actionType === 'SetStorageClass' ? '' : 'display:none'}">
            <label>Target Storage Class</label>
            <select id="lc-storage-class">
              ${storageClasses.map(sc => `<option value="${sc}" ${action.storageClass === sc ? 'selected' : ''}>${sc}</option>`).join('')}
            </select>
          </div>

          <div class="form-group">
            <label>Age (days)</label>
            <input type="number" id="lc-age" min="0" placeholder="e.g. 30" value="${cond.age ?? ''}">
            <span class="form-help">Object age in days</span>
          </div>
          <div class="form-group">
            <label>Created Before</label>
            <input type="date" id="lc-created-before" value="${cond.createdBefore || ''}">
          </div>
          <div class="form-group">
            <label>Number of Newer Versions</label>
            <input type="number" id="lc-num-newer" min="0" placeholder="e.g. 3" value="${cond.numNewerVersions ?? ''}">
          </div>
          <div class="form-group">
            <label>Live State</label>
            <select id="lc-is-live">
              <option value="">Any</option>
              <option value="true" ${cond.isLive === true ? 'selected' : ''}>Live only</option>
              <option value="false" ${cond.isLive === false ? 'selected' : ''}>Non-current only</option>
            </select>
          </div>
          <div class="form-group">
            <label>Days Since Noncurrent</label>
            <input type="number" id="lc-days-noncurrent" min="0" placeholder="e.g. 7" value="${cond.daysSinceNoncurrentTime ?? ''}">
          </div>
          <div class="form-group">
            <label>Noncurrent Before</label>
            <input type="date" id="lc-noncurrent-before" value="${cond.noncurrentTimeBefore || ''}">
          </div>
          <div class="form-group">
            <label>Days Since Custom Time</label>
            <input type="number" id="lc-days-custom" min="0" placeholder="e.g. 90" value="${cond.daysSinceCustomTime ?? ''}">
          </div>
          <div class="form-group">
            <label>Custom Time Before</label>
            <input type="date" id="lc-custom-before" value="${cond.customTimeBefore || ''}">
          </div>
          <div class="form-group">
            <label>Matches Storage Class</label>
            <input type="text" id="lc-matches-class" placeholder="STANDARD, NEARLINE" value="${(cond.matchesStorageClass || []).join(', ')}">
            <span class="form-help">Comma-separated</span>
          </div>
          <div class="form-group">
            <label>Matches Prefix</label>
            <input type="text" id="lc-matches-prefix" placeholder="logs/, tmp/" value="${(cond.matchesPrefix || []).join(', ')}">
            <span class="form-help">Comma-separated</span>
          </div>
          <div class="form-group">
            <label>Matches Suffix</label>
            <input type="text" id="lc-matches-suffix" placeholder=".log, .tmp" value="${(cond.matchesSuffix || []).join(', ')}">
            <span class="form-help">Comma-separated</span>
          </div>
        </div>`;
    },

    _onActionChange() {
      const v = document.getElementById('lc-action-type').value;
      document.getElementById('lc-storage-class-group').style.display = v === 'SetStorageClass' ? '' : 'none';
    },

    _readForm() {
      const actionType = document.getElementById('lc-action-type').value;
      const action = { type: actionType };
      if (actionType === 'SetStorageClass') action.storageClass = document.getElementById('lc-storage-class').value;

      const condition = {};
      const age = document.getElementById('lc-age').value;
      if (age !== '') condition.age = parseInt(age, 10);
      const cb = document.getElementById('lc-created-before').value;
      if (cb) condition.createdBefore = cb;
      const nn = document.getElementById('lc-num-newer').value;
      if (nn !== '') condition.numNewerVersions = parseInt(nn, 10);
      const il = document.getElementById('lc-is-live').value;
      if (il === 'true') condition.isLive = true;
      else if (il === 'false') condition.isLive = false;
      const dn = document.getElementById('lc-days-noncurrent').value;
      if (dn !== '') condition.daysSinceNoncurrentTime = parseInt(dn, 10);
      const nb = document.getElementById('lc-noncurrent-before').value;
      if (nb) condition.noncurrentTimeBefore = nb;
      const dc = document.getElementById('lc-days-custom').value;
      if (dc !== '') condition.daysSinceCustomTime = parseInt(dc, 10);
      const ctb = document.getElementById('lc-custom-before').value;
      if (ctb) condition.customTimeBefore = ctb;
      const mc = document.getElementById('lc-matches-class').value.split(',').map(s => s.trim()).filter(Boolean);
      if (mc.length) condition.matchesStorageClass = mc;
      const mp = document.getElementById('lc-matches-prefix').value.split(',').map(s => s.trim()).filter(Boolean);
      if (mp.length) condition.matchesPrefix = mp;
      const ms = document.getElementById('lc-matches-suffix').value.split(',').map(s => s.trim()).filter(Boolean);
      if (ms.length) condition.matchesSuffix = ms;

      return { action, condition };
    },

    _showAddForm() {
      const body = document.getElementById('lifecycle-modal-body');
      body.innerHTML = `<h4 style="margin-bottom:12px">Add Lifecycle Rule</h4>${this._buildFormHtml()}`;
      const footer = document.getElementById('lifecycle-modal-footer');
      footer.innerHTML = `<button class="btn btn-secondary" onclick="App.lifecycle._renderRulesList()">Cancel</button>
        <button class="btn btn-primary" onclick="App.lifecycle._saveNewRule()">Add Rule</button>`;
    },

    _showEditForm(idx) {
      const rule = this._rules[idx];
      const body = document.getElementById('lifecycle-modal-body');
      body.innerHTML = `<h4 style="margin-bottom:12px">Edit Rule #${idx + 1}</h4>${this._buildFormHtml(rule)}`;
      const footer = document.getElementById('lifecycle-modal-footer');
      footer.innerHTML = `<button class="btn btn-secondary" onclick="App.lifecycle._renderRulesList()">Cancel</button>
        <button class="btn btn-primary" onclick="App.lifecycle._saveEditRule(${idx})">Save Changes</button>`;
    },

    async _saveNewRule() {
      const rule = this._readForm();
      this._rules.push(rule);
      await this._pushRules();
    },

    async _saveEditRule(idx) {
      const rule = this._readForm();
      this._rules[idx] = rule;
      await this._pushRules();
    },

    async _deleteRule(idx) {
      if (!confirm(`Delete rule #${idx + 1}?`)) return;
      this._rules.splice(idx, 1);
      await this._pushRules();
    },

    async _pushRules() {
      const body = document.getElementById('lifecycle-modal-body');
      body.innerHTML = '<div class="loading-state"><div class="spinner"></div><p>Saving...</p></div>';
      try {
        await GCSApi.setLifecycle(this._bucket, this._rules);
        App.toast('Lifecycle rules updated', 'success');
        // Re-fetch to ensure consistency
        this._rules = await GCSApi.getLifecycle(this._bucket);
        this._renderRulesList();
        // Restore footer
        document.getElementById('lifecycle-modal-footer').innerHTML = '<button class="btn btn-secondary" onclick="App.lifecycle.closeModal()">Close</button>';
      } catch (e) {
        body.innerHTML = `<p style="color:var(--danger)">Error: ${escHtml(e.message)}</p>`;
        App.toast(`Failed: ${e.message}`, 'error');
      }
    },
  },

  /* ==================== Modal ==================== */
  modal: {
    _onConfirm: null,
    show(title, body, onConfirm) {
      document.getElementById('modal-title').textContent = title;
      document.getElementById('modal-body').innerHTML = body;
      const btn = document.getElementById('modal-confirm');
      btn.style.display = onConfirm ? '' : 'none';
      this._onConfirm = onConfirm;
      btn.onclick = () => { if (this._onConfirm) this._onConfirm(); };
      document.getElementById('modal-overlay').classList.remove('hidden');
    },
    close() { document.getElementById('modal-overlay').classList.add('hidden'); this._onConfirm = null; },
  },

  /* ==================== Toast ==================== */
  toast(msg, type = 'info') {
    const c = document.getElementById('toast-container'), el = document.createElement('div');
    el.className = `toast ${type}`; el.textContent = msg;
    c.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, 4000);
  },
};

/* ============================================================
   DOM Wiring
   ============================================================ */
document.addEventListener('DOMContentLoaded', () => {
  const dropZone = document.getElementById('drop-zone');
  const fileInput = document.getElementById('key-file-input');
  dropZone.addEventListener('dragover', e => { e.preventDefault(); dropZone.classList.add('dragover'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone.addEventListener('drop', e => { e.preventDefault(); dropZone.classList.remove('dragover'); if (e.dataTransfer.files[0]) readF(e.dataTransfer.files[0]); });
  fileInput.addEventListener('change', () => { if (fileInput.files[0]) readF(fileInput.files[0]); });
  function readF(file) {
    const r = new FileReader();
    r.onload = e => { App.auth.fileContent = e.target.result; const n = document.getElementById('file-name'); n.textContent = `✓ ${file.name}`; n.classList.remove('hidden'); };
    r.readAsText(file);
  }
  document.getElementById('modal-overlay').addEventListener('click', e => { if (e.target === e.currentTarget) App.modal.close(); });
  document.getElementById('retention-modal').addEventListener('click', e => { if (e.target === e.currentTarget) App.bucketDetail.closeRetentionModal(); });
  document.getElementById('lifecycle-modal').addEventListener('click', e => { if (e.target === e.currentTarget) App.lifecycle.closeModal(); });
});
