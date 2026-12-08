const state = {
  admin: null,
  activeTab: 'overview',
  overview: null,
  ai: null,
  storiesData: null,
  remoteData: null,
  securityData: null
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function toast(msg, isErr = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.style.borderColor = isErr ? '#ef4444' : '#f59e0b';
  el.classList.remove('hidden');
  clearTimeout(window.__toastTimer);
  window.__toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTime(ts) {
  if (!ts) return '—';
  return new Date(Number(ts)).toLocaleString();
}

async function api(path, opts = {}) {
  const resp = await fetch(path, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
  return data;
}

function openModal(html) {
  $('#modalContent').innerHTML = html;
  $('#modalRoot').classList.remove('hidden');
}

function closeModal() {
  $('#modalRoot').classList.add('hidden');
  $('#modalContent').innerHTML = '';
}
$('#modalRoot').addEventListener('click', (e) => {
  if (e.target.id === 'modalRoot') closeModal();
});

async function checkSession() {
  try {
    const me = await api('/api/admin/me');
    state.admin = me.admin;
    $('#loginScreen').classList.add('hidden');
    $('#appLayout').classList.remove('hidden');
    $('#adminWhoami').textContent = `${me.admin.username} (${me.admin.role})`;
    await loadActiveTab();
  } catch {
    state.admin = null;
    $('#appLayout').classList.add('hidden');
    $('#loginScreen').classList.remove('hidden');
  }
}

$('#btnLogin').addEventListener('click', async () => {
  $('#loginErr').textContent = '';
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({
        username: $('#loginUser').value.trim(),
        password: $('#loginPass').value
      })
    });
    $('#loginPass').value = '';
    await checkSession();
    toast('Signed in to Master Control');
  } catch (e) {
    $('#loginErr').textContent = e.message;
  }
});

$('#btnLogout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
  state.admin = null;
  await checkSession();
});

function switchTab(tabName) {
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  state.activeTab = tabName;
  $$('.tab-view').forEach((v) => v.classList.add('hidden'));
  $(`#tab-${tabName}`).classList.remove('hidden');
  const titles = {
    overview: ['Dashboard Overview', 'Users, JSON story library, remote status & system health'],
    ai: ['AI Settings (Optional • Books Only)', 'Stories are 100% JSON-driven; AI keys remain optional for Granth verses'],
    stories: ['Story JSON Manager', 'Upload ChatGPT JSON packs, preview, merge, update, categorize & export'],
    remote: ['App Remote Management', 'Maintenance mode, feature flags, home content, categories & books'],
    notifications: ['App Notifications', 'Push synced alerts and daily reminders to connected users'],
    security: ['Security & Audit Logs', 'Role-based admin access & immutable activity trail']
  };
  $('#pageTitle').textContent = titles[tabName][0];
  $('#pageSub').textContent = titles[tabName][1];
  return loadActiveTab();
}

$$('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('#btnRefreshTab').addEventListener('click', () => loadActiveTab());

$('#btnQuickUploadJson').addEventListener('click', async () => {
  await switchTab('stories');
  $('#storyJsonBox')?.scrollIntoView({ behavior: 'smooth' });
});

$('#btnQuickExportJson').addEventListener('click', () => exportCurrentStoriesJson());

async function exportCurrentStoriesJson() {
  try {
    const data = await api('/api/admin/stories/export-json');
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `naamjaap-stories-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`Exported ${data.totalCount} stories as JSON`);
  } catch (e) {
    toast(e.message, true);
  }
}

async function loadActiveTab() {
  if (!state.admin) return;
  try {
    if (state.activeTab === 'overview') await renderOverview();
    else if (state.activeTab === 'ai') await renderAi();
    else if (state.activeTab === 'stories') await renderStories();
    else if (state.activeTab === 'remote') await renderRemote();
    else if (state.activeTab === 'notifications') await renderNotifications();
    else if (state.activeTab === 'security') await renderSecurity();
  } catch (e) {
    toast(e.message, true);
  }
}

async function renderOverview() {
  const o = await api('/api/admin/overview');
  state.overview = o;
  $('#syncVerBadge').textContent = `Sync Version: v${o.syncVersion}`;

  const aiBadge = !o.aiEnabled
    ? '<span class="badge badge-red">DISABLED</span>'
    : o.systemHealth.primaryAi === 'READY'
      ? '<span class="badge badge-green">ONLINE</span>'
      : `<span class="badge badge-gold">${esc(o.systemHealth.primaryAi)}</span>`;

  $('#tab-overview').innerHTML = `
    <div class="grid-4">
      <div class="card"><div class="kpi-label">Total App Users</div><div class="kpi-val">${o.totalUsers}</div><div class="kpi-sub">Active (24h): ${o.activeUsers}</div></div>
      <div class="card"><div class="kpi-label">Published Stories</div><div class="kpi-val">${o.totalStories}</div><div class="kpi-sub">Today: ${o.todayStories} • Pending: ${o.pendingStories}</div></div>
      <div class="card"><div class="kpi-label">Story Engine</div><div style="margin-top:8px;"><span class="badge badge-green">MANUAL JSON</span></div><div class="kpi-sub">Zero AI API dependency • Auto-synced offline</div></div>
      <div class="card"><div class="kpi-label">Sync & Status</div><div class="kpi-val">v${o.syncVersion}</div><div class="kpi-sub">${o.maintenanceEnabled ? 'Maintenance ON' : 'Live Sync Healthy'}</div></div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>System Health & Schedule</h3>
        <div class="switch-row"><span>Database (SQLite WAL)</span><span class="badge badge-green">${esc(o.systemHealth.database)}</span></div>
        <div class="switch-row"><span>Daily Story Scheduler</span><span class="badge badge-gold">${esc(o.systemHealth.scheduler)}</span></div>
        <div class="switch-row"><span>Maintenance Mode</span>${o.maintenanceEnabled ? '<span class="badge badge-red">ACTIVE</span>' : '<span class="badge badge-green">NORMAL</span>'}</div>
        <div class="switch-row"><span>Last Successful Update</span><span class="kpi-sub">${fmtTime(o.lastSuccessfulUpdate)}</span></div>
        <div class="switch-row"><span>Next Scheduled Generation</span><span class="kpi-sub">${fmtTime(o.nextScheduledGeneration)}</span></div>
      </div>

      <div class="card">
        <h3>Recent AI / API Errors</h3>
        ${o.recentErrors.length === 0
          ? '<p class="sub">Zero API errors recorded.</p>'
          : `<table><thead><tr><th>Provider</th><th>Error</th><th>Time</th></tr></thead><tbody>
              ${o.recentErrors.map((e) => `<tr><td>${esc(e.provider_id)}<br><small>${esc(e.model)}</small></td><td style="color:#fca5a5;">${esc(e.error_msg)}</td><td>${fmtTime(e.created_at)}</td></tr>`).join('')}
            </tbody></table>`}
      </div>
    </div>

    <div class="card">
      <h3>Recent Admin & Scheduler Activity</h3>
      <table>
        <thead><tr><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th>Time</th></tr></thead>
        <tbody>
          ${o.recentAudit.map((a) => `<tr><td>${esc(a.admin_username)} <span class="badge badge-grey">${esc(a.role)}</span></td><td>${esc(a.action)}</td><td>${esc(a.target)}</td><td><small>${esc(a.details)}</small></td><td>${fmtTime(a.created_at)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;
}

async function renderAi() {
  const data = await api('/api/admin/ai/state');
  state.ai = data;
  const s = data.settings;
  const canKeys = state.admin.role === 'super_admin';

  $('#tab-ai').innerHTML = `
    <div class="card">
      <h3>Global AI Configuration</h3>
      <div class="grid-4" style="margin-top:12px;">
        <div class="field"><label>AI System Enabled</label><select id="aiGlobalEnabled"><option value="1" ${s.ai_enabled ? 'selected' : ''}>Enabled</option><option value="0" ${!s.ai_enabled ? 'selected' : ''}>Disabled</option></select></div>
        <div class="field"><label>Daily Story Target</label><input id="aiDailyTarget" type="number" value="${s.daily_story_target}" /></div>
        <div class="field"><label>Stories Per Category</label><input id="aiPerCat" type="number" value="${s.stories_per_category}" /></div>
        <div class="field"><label>Daily Language</label><select id="aiLang">${['Hinglish','Hindi','English'].map((l) => `<option ${s.default_language===l?'selected':''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>Schedule Hour (0-23)</label><input id="aiCronHour" type="number" min="0" max="23" value="${s.generation_cron_hour}" /></div>
        <div class="field"><label>Auto-Publish AI Stories</label><select id="aiAutoPub"><option value="1" ${s.auto_publish_stories ? 'selected' : ''}>Auto Publish</option><option value="0" ${!s.auto_publish_stories ? 'selected' : ''}>Require Admin Approval</option></select></div>
      </div>
      <div class="field"><label>Response Style / System Prompt Instructions</label><textarea id="aiPromptStyle">${esc(s.system_prompt_style)}</textarea></div>
      <button id="btnSaveGlobalAi" class="btn btn-primary btn-sm">Save AI Settings</button>
    </div>

    <div class="grid-2">
      ${data.providers.map((p) => `
        <div class="card" data-prov="${p.id}">
          <div class="row between">
            <div>
              <h3>${esc(p.display_name)}</h3>
              <div class="kpi-sub">Today calls: ${p.today_calls} / ${p.daily_limit} • Key: ${p.has_key ? `<code>${esc(p.key_hint)}</code>` : 'Not set'}</div>
            </div>
            <div>
              ${p.is_primary ? '<span class="badge badge-gold">PRIMARY</span> ' : ''}
              <span class="badge ${p.status === 'READY' ? 'badge-green' : (p.status === 'ERROR' ? 'badge-red' : 'badge-grey')}">${esc(p.status)}</span>
            </div>
          </div>
          ${p.last_error ? `<div class="kpi-sub" style="color:#fca5a5; margin-top:6px;">Last Error: ${esc(p.last_error)}</div>` : ''}
          <div class="grid-2" style="margin-top:12px; gap:10px;">
            <div class="field"><label>Model Name</label><input class="p-model" value="${esc(p.model)}" list="models-${p.id}" />
              <datalist id="models-${p.id}">${p.available_models.map((m) => `<option value="${esc(m)}">`).join('')}</datalist>
            </div>
            <div class="field"><label>Daily Limit (calls)</label><input class="p-limit" type="number" value="${p.daily_limit}" /></div>
            <div class="field"><label>Temperature</label><input class="p-temp" type="number" step="0.05" min="0" max="1.5" value="${p.temperature}" /></div>
            <div class="field"><label>Enabled</label><select class="p-en"><option value="1" ${p.enabled?'selected':''}>Yes</option><option value="0" ${!p.enabled?'selected':''}>No</option></select></div>
          </div>
          ${canKeys ? `<div class="field"><label>Set New Encrypted API Key (leave empty to keep existing)</label><input class="p-key" type="password" placeholder="Paste ${esc(p.id)} API key..." /></div>` : ''}
          <div class="row">
            <button class="btn btn-primary btn-sm btn-save-prov">Save Provider</button>
            ${!p.is_primary ? '<button class="btn btn-secondary btn-sm btn-make-primary">Set Primary</button>' : ''}
            <button class="btn btn-secondary btn-sm btn-test-prov">Test API</button>
          </div>
        </div>
      `).join('')}
    </div>

    <div class="card">
      <h3>AI Usage & Latency Logs</h3>
      <table>
        <thead><tr><th>Provider / Model</th><th>Purpose</th><th>Status</th><th>Stories</th><th>Tokens</th><th>Latency</th><th>Time</th></tr></thead>
        <tbody>
          ${data.usageLogs.map((l) => `<tr><td>${esc(l.provider_id)} • <small>${esc(l.model)}</small></td><td>${esc(l.purpose)}</td><td><span class="badge ${l.status==='SUCCESS'?'badge-green':'badge-red'}">${esc(l.status)}</span></td><td>${l.stories_generated}</td><td>${l.tokens_est}</td><td>${l.latency_ms}ms</td><td>${fmtTime(l.created_at)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;

  $('#btnSaveGlobalAi').addEventListener('click', async () => {
    try {
      await api('/api/admin/ai/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ai_enabled: $('#aiGlobalEnabled').value === '1',
          daily_story_target: Number($('#aiDailyTarget').value),
          stories_per_category: Number($('#aiPerCat').value),
          default_language: $('#aiLang').value,
          generation_cron_hour: Number($('#aiCronHour').value),
          auto_publish_stories: $('#aiAutoPub').value === '1',
          system_prompt_style: $('#aiPromptStyle').value
        })
      });
      toast('Global AI settings saved');
      await renderAi();
    } catch (e) { toast(e.message, true); }
  });

  $$('[data-prov]').forEach((card) => {
    const id = card.dataset.prov;
    card.querySelector('.btn-save-prov').addEventListener('click', async () => {
      try {
        const body = {
          model: card.querySelector('.p-model').value.trim(),
          daily_limit: Number(card.querySelector('.p-limit').value),
          temperature: Number(card.querySelector('.p-temp').value),
          enabled: card.querySelector('.p-en').value === '1'
        };
        const keyInput = card.querySelector('.p-key');
        if (keyInput && keyInput.value.trim()) body.api_key = keyInput.value.trim();
        await api(`/api/admin/ai/providers/${id}`, { method: 'PUT', body: JSON.stringify(body) });
        toast(`${id} updated securely`);
        await renderAi();
      } catch (e) { toast(e.message, true); }
    });
    const primBtn = card.querySelector('.btn-make-primary');
    if (primBtn) {
      primBtn.addEventListener('click', async () => {
        try {
          await api(`/api/admin/ai/providers/${id}`, { method: 'PUT', body: JSON.stringify({ is_primary: true, enabled: true }) });
          toast(`${id} set as Primary AI Provider`);
          await renderAi();
        } catch (e) { toast(e.message, true); }
      });
    }
    card.querySelector('.btn-test-prov').addEventListener('click', async () => {
      try {
        const res = await api(`/api/admin/ai/providers/${id}/test`, { method: 'POST', body: '{}' });
        toast(`${id} connected cleanly in ${res.latencyMs}ms`);
        await renderAi();
      } catch (e) { toast(e.message, true); }
    });
  });
}

async function renderStories() {
  const filterCat = $('#stCat')?.value || '';
  const filterStatus = $('#stStatus')?.value || '';
  const filterQ = $('#stSearch')?.value || '';
  const qs = new URLSearchParams({ category: filterCat, status: filterStatus, q: filterQ, limit: '400' });
  const data = await api(`/api/admin/stories?${qs.toString()}`);
  state.storiesData = data;
  const draftJson = state.draftStoryJson || '';

  $('#tab-stories').innerHTML = `
    <div id="storyJsonBox" class="card">
      <div class="row between">
        <div>
          <h3>Manual Story JSON Upload & Import</h3>
          <div class="kpi-sub">Upload a ChatGPT .json file (40, 100, 200+ stories) — auto-categorized, duplicate-safe, synced automatically to apps</div>
        </div>
        <div class="row">
          <button id="btnSampleJson" class="btn btn-secondary btn-sm">Load Sample JSON</button>
          <button id="btnManageCats" class="btn btn-secondary btn-sm">Manage Categories</button>
          <button id="btnExportJsonTop" class="btn btn-secondary btn-sm">Export Current JSON</button>
        </div>
      </div>

      <div class="grid-2" style="margin-top:14px;">
        <div>
          <div class="field">
            <label>Upload .json File</label>
            <input id="storyJsonFile" type="file" accept=".json,application/json" />
          </div>
          <div class="field">
            <label>Or Paste JSON Array / {"stories":[...]} Here</label>
            <textarea id="storyJsonInput" style="min-height:150px; font-family:monospace; font-size:12px;" placeholder='{"stories":[{"title":"...","deity_name":"Shri Krishna","category":"Shri Krishna Leela","description":"...","full_story":"...","moral":"...","thumbnail":""}]}'>${esc(draftJson)}</textarea>
          </div>
          <div class="row">
            <button id="btnPreviewJson" class="btn btn-secondary btn-sm">Preview Stories</button>
            <button id="btnImportMerge" class="btn btn-primary btn-sm">Import Stories (Add New Only)</button>
            <button id="btnImportUpsert" class="btn btn-secondary btn-sm">Update Existing Stories</button>
          </div>
        </div>

        <div>
          <div id="jsonPreviewPane" class="card" style="background:rgba(0,0,0,0.3); margin-bottom:0; max-height:285px; overflow-y:auto;">
            <div class="kpi-label">JSON Validation & Preview</div>
            <p class="sub" style="margin-top:8px;">Select a .json file or paste JSON on the left and click <strong>Preview Stories</strong> to validate duplicates, categories, deity names, descriptions, and thumbnails before importing.</p>
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="row between">
        <div class="row" style="flex:1;">
          <input id="stSearch" placeholder="Search title, deity, description or story..." value="${esc(filterQ)}" style="max-width:250px;" />
          <select id="stCat" style="max-width:220px;">
            <option value="">All Categories (${data.categories.length})</option>
            ${data.categories.map((c) => `<option value="${esc(c.name)}" ${filterCat===c.name?'selected':''}>${esc(c.name)}</option>`).join('')}
          </select>
          <select id="stStatus" style="max-width:140px;">
            <option value="">All Status</option>
            ${['published','pending','rejected'].map((st) => `<option value="${st}" ${filterStatus===st?'selected':''}>${st}</option>`).join('')}
          </select>
          <button id="btnFilterStories" class="btn btn-secondary btn-sm">Filter</button>
        </div>
        <button id="btnAddManualStory" class="btn btn-primary btn-sm">+ Add Single Story</button>
      </div>
    </div>

    <div class="card">
      <div class="row between" style="margin-bottom:10px;">
        <h3>Story Library (${data.stories.length} shown)</h3>
        <span class="kpi-sub">Existing stories are never deleted automatically</span>
      </div>
      <table>
        <thead><tr><th>Date</th><th>Category / Deity</th><th>Title & Description</th><th>Status</th><th>Actions</th></tr></thead>
        <tbody>
          ${data.stories.length === 0 ? '<tr><td colspan="5" class="sub">No stories found. Upload a ChatGPT JSON pack above or add one manually!</td></tr>' : data.stories.map((st) => `
            <tr>
              <td>${esc(st.date_key)}</td>
              <td><span class="badge badge-gold">${esc(st.category)}</span><br><small class="sub">${esc(st.deity_name || 'Sanatan')}</small></td>
              <td><strong>${esc(st.title)}</strong><br><small class="sub">${esc((st.description || st.body).slice(0, 120))}...</small></td>
              <td><span class="badge ${st.status==='published'?'badge-green':(st.status==='pending'?'badge-gold':'badge-red')}">${esc(st.status)}</span></td>
              <td class="row">
                <button class="btn btn-secondary btn-sm btn-edit-st" data-id="${esc(st.id)}">Edit</button>
                ${st.status !== 'published' ? `<button class="btn btn-primary btn-sm btn-pub-st" data-id="${esc(st.id)}">Publish</button>` : ''}
                ${st.status !== 'rejected' ? `<button class="btn btn-secondary btn-sm btn-rej-st" data-id="${esc(st.id)}">Hide</button>` : ''}
                <button class="btn btn-danger btn-sm btn-del-st" data-id="${esc(st.id)}">Delete</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  if (state.lastPreviewReport) renderPreviewReport(state.lastPreviewReport);

  $('#storyJsonInput').addEventListener('input', (e) => {
    state.draftStoryJson = e.target.value;
  });

  $('#storyJsonFile').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    state.draftStoryJson = text;
    $('#storyJsonInput').value = text;
    await runJsonPreview();
  });

  $('#btnSampleJson').addEventListener('click', () => {
    const sample = {
      stories: [
        {
          title: 'Makhan Chori Aur Yashoda Maa Ka Prem',
          deity_name: 'Shri Krishna',
          category: 'Shri Krishna Leela',
          description: 'Bal Krishna ki natkhat makhan chori aur Yashoda Maiya ke vatsalya prem ki madhur leela.',
          full_story: 'Gokul mein jab nanhe Kanhaiya apne sakhaon ke saath chupke se makhan handi tak pahunche, to unhone pehle bandaron ko khilaya aur phir hans kar sabko prasad diya. Yashoda Maiya jab dantne aayin to Lala ki bholi muskaan dekh kar unka krodh prem mein badal gaya.',
          moral: 'Prabhu ke saath prem aur nishchhal bhav hi sabse badi bhakti hai.',
          thumbnail: ''
        },
        {
          title: 'Neelkanth Mahadev Ki Karuna',
          deity_name: 'Bhagwan Shiv',
          category: 'Bhakti Stories',
          description: 'Samudra manthan mein sansar ki raksha ke liye Bhagwan Shiv ne Halahal vish grahan kiya.',
          full_story: 'Jab devtaon aur asuron ke samudra manthan se bhayankar Halahal vish nikla to poori srishti jalne lagi. Tab sansar ke kalyan ke liye Bhagwan Bholenath ne bina sankoch vish ko apne kanth mein dharan kar liya aur Neelkanth kehlaye.',
          moral: 'Dusron ke dukh door karne ka sankalp hi saccha daivatva hai.',
          thumbnail: ''
        }
      ]
    };
    const formatted = JSON.stringify(sample, null, 2);
    state.draftStoryJson = formatted;
    $('#storyJsonInput').value = formatted;
    runJsonPreview();
  });

  $('#btnPreviewJson').addEventListener('click', () => runJsonPreview());
  $('#btnImportMerge').addEventListener('click', () => runJsonImport('merge'));
  $('#btnImportUpsert').addEventListener('click', () => runJsonImport('upsert'));
  $('#btnExportJsonTop').addEventListener('click', () => exportCurrentStoriesJson());
  $('#btnManageCats').addEventListener('click', () => showManageCategoriesModal());

  $('#btnFilterStories').addEventListener('click', () => renderStories());
  $('#btnAddManualStory').addEventListener('click', () => showStoryModal(null));
  $$('.btn-edit-st').forEach((b) => b.addEventListener('click', () => {
    const item = data.stories.find((x) => x.id === b.dataset.id);
    if (item) showStoryModal(item);
  }));
  $$('.btn-pub-st').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/stories/${encodeURIComponent(b.dataset.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'published' }) });
    toast('Story published & synced to apps');
    await renderStories();
  }));
  $$('.btn-rej-st').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/stories/${encodeURIComponent(b.dataset.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'rejected' }) });
    toast('Story hidden across synced apps');
    await renderStories();
  }));
  $$('.btn-del-st').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this individual story? Other existing stories remain untouched.')) return;
    await api(`/api/admin/stories/${encodeURIComponent(b.dataset.id)}`, { method: 'DELETE' });
    toast('Story deleted across server & next app sync');
    await renderStories();
  }));
}

async function runJsonPreview() {
  const raw = $('#storyJsonInput')?.value || '';
  try {
    const report = await api('/api/admin/stories/preview-json', {
      method: 'POST',
      body: JSON.stringify({ json: raw })
    });
    state.lastPreviewReport = report;
    renderPreviewReport(report);
    if (report.valid) toast(`Validated ${report.summary.validCount} stories (${report.summary.newCount} new)`);
    else toast(report.errors[0] || 'JSON validation failed', true);
  } catch (e) {
    toast(e.message, true);
  }
}

function renderPreviewReport(report) {
  const pane = $('#jsonPreviewPane');
  if (!pane) return;
  if (!report.valid) {
    pane.innerHTML = `
      <div class="badge badge-red">VALIDATION ERROR</div>
      <ul style="color:#fca5a5; font-size:12.5px; padding-left:18px; margin-top:10px;">
        ${(report.errors || []).map((err) => `<li>${esc(err)}</li>`).join('')}
      </ul>
    `;
    return;
  }
  const s = report.summary;
  pane.innerHTML = `
    <div class="row between">
      <span class="badge badge-green">VALID JSON PACK</span>
      <small class="sub">Total: ${s.totalInput} • New: ${s.newCount} • Existing/Duplicates: ${s.duplicateCount}</small>
    </div>
    ${report.newCategories?.length ? `<div class="kpi-sub" style="margin-top:6px; color:#fde68a;">Auto-new categories: ${report.newCategories.map(esc).join(', ')}</div>` : ''}
    ${report.warnings?.length ? `<div class="kpi-sub" style="margin-top:4px; color:#fca5a5;">${report.warnings.slice(0,3).map(esc).join('<br>')}</div>` : ''}
    <div style="margin-top:10px;">
      ${report.stories.slice(0, 50).map((st) => `
        <div style="padding:8px 0; border-bottom:1px solid rgba(255,255,255,0.07);">
          <div class="row between">
            <strong>${esc(st.title)}</strong>
            <span class="badge ${st.is_existing ? 'badge-gold' : 'badge-green'}">${st.is_existing ? 'EXISTING' : 'NEW'}</span>
          </div>
          <small class="sub">${esc(st.category)} • ${esc(st.deity_name)} ${st.thumbnail ? '• Has Thumbnail' : ''}</small><br>
          <small style="color:#d6d3d1;">${esc(st.description)}</small>
        </div>
      `).join('')}
      ${report.stories.length > 50 ? `<div class="kpi-sub" style="margin-top:8px;">...and ${report.stories.length - 50} more validated stories ready to import.</div>` : ''}
    </div>
  `;
}

async function runJsonImport(mode) {
  const raw = $('#storyJsonInput')?.value || '';
  try {
    const res = await api('/api/admin/stories/import-json', {
      method: 'POST',
      body: JSON.stringify({ json: raw, mode })
    });
    state.lastPreviewReport = null;
    state.draftStoryJson = '';
    toast(`Imported: +${res.inserted} new, ${res.updated} updated, ${res.skipped} duplicate skipped (Sync v${res.syncVersion})`);
    await renderStories();
  } catch (e) {
    toast(e.message, true);
  }
}

function showManageCategoriesModal() {
  const cats = state.storiesData?.categories || [];
  openModal(`
    <div class="row between">
      <h3>Manage Story Categories</h3>
      <button class="btn btn-secondary btn-sm" onclick="document.getElementById('modalRoot').classList.add('hidden')">Close</button>
    </div>
    <div class="row" style="margin-top:12px;">
      <input id="newCatName" placeholder="New category name (e.g. Hanuman Chalisa Leela)" style="flex:1;" />
      <button id="btnCreateNewCat" class="btn btn-primary btn-sm">Add</button>
    </div>
    <table style="margin-top:12px;">
      <thead><tr><th>Name</th><th>Active</th><th>Actions</th></tr></thead>
      <tbody>
        ${cats.map((c) => `
          <tr data-mcat="${c.id}">
            <td><input class="mc-name" value="${esc(c.name)}" /></td>
            <td><input class="mc-en" type="checkbox" ${c.enabled?'checked':''} /></td>
            <td class="row">
              <button class="btn btn-secondary btn-sm btn-mc-save">Save</button>
              <button class="btn btn-danger btn-sm btn-mc-del">Delete</button>
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `);
  $('#btnCreateNewCat').addEventListener('click', async () => {
    const name = $('#newCatName').value.trim();
    if (!name) return;
    await api('/api/admin/categories', { method: 'POST', body: JSON.stringify({ name, enabled: true }) });
    toast('Category added');
    await renderStories();
    showManageCategoriesModal();
  });
  $$('[data-mcat]').forEach((row) => {
    const id = Number(row.dataset.mcat);
    row.querySelector('.btn-mc-save').addEventListener('click', async () => {
      await api('/api/admin/categories', {
        method: 'POST',
        body: JSON.stringify({ id, name: row.querySelector('.mc-name').value.trim(), enabled: row.querySelector('.mc-en').checked })
      });
      toast('Category updated');
      await renderStories();
    });
    row.querySelector('.btn-mc-del').addEventListener('click', async () => {
      await api(`/api/admin/categories/${id}`, { method: 'DELETE' });
      toast('Category removed');
      await renderStories();
      showManageCategoriesModal();
    });
  });
}

function showStoryModal(story) {
  const cats = state.storiesData?.categories || [];
  openModal(`
    <h3>${story ? 'Edit Story' : 'Create Single Story'}</h3>
    <div class="field" style="margin-top:12px;"><label>Title</label><input id="mStTitle" value="${esc(story?.title || '')}" /></div>
    <div class="grid-2" style="gap:10px;">
      <div class="field"><label>Deity Name</label><input id="mStDeity" value="${esc(story?.deity_name || 'Shri Krishna')}" /></div>
      <div class="field"><label>Category</label><select id="mStCat">${cats.map((c) => `<option ${story?.category===c.name?'selected':''}>${esc(c.name)}</option>`).join('')}</select></div>
      <div class="field"><label>Thumbnail URL (optional)</label><input id="mStThumb" value="${esc(story?.thumbnail || '')}" placeholder="https://..." /></div>
      <div class="field"><label>Status</label><select id="mStStatus">${['published','pending','rejected'].map((s) => `<option ${story?.status===s?'selected':''}>${s}</option>`).join('')}</select></div>
    </div>
    <div class="field"><label>Short Description</label><input id="mStDesc" value="${esc(story?.description || '')}" /></div>
    <div class="field"><label>Full Story</label><textarea id="mStBody" style="min-height:130px;">${esc(story?.body || '')}</textarea></div>
    <div class="field"><label>Moral / Sikh</label><input id="mStMoral" value="${esc(story?.moral || '')}" /></div>
    <div class="row between">
      <button class="btn btn-secondary btn-sm" onclick="document.getElementById('modalRoot').classList.add('hidden')">Cancel</button>
      <button id="mStSave" class="btn btn-primary btn-sm">Save & Sync</button>
    </div>
  `);
  $('#mStSave').addEventListener('click', async () => {
    try {
      const payload = {
        title: $('#mStTitle').value.trim(),
        deity_name: $('#mStDeity').value.trim(),
        category: $('#mStCat').value,
        thumbnail: $('#mStThumb').value.trim(),
        description: $('#mStDesc').value.trim(),
        status: $('#mStStatus').value,
        body: $('#mStBody').value.trim(),
        full_story: $('#mStBody').value.trim(),
        moral: $('#mStMoral').value.trim()
      };
      if (story) {
        await api(`/api/admin/stories/${encodeURIComponent(story.id)}`, { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await api('/api/admin/stories', { method: 'POST', body: JSON.stringify(payload) });
      }
      closeModal();
      toast('Story saved & synced to apps');
      await renderStories();
    } catch (e) { toast(e.message, true); }
  });
}

async function renderRemote() {
  const data = await api('/api/admin/config');
  state.remoteData = data;
  const c = data.config;
  const maint = c.maintenance_mode || {};
  const feat = c.features || {};
  const home = c.home_content || {};
  const ann = c.announcement || {};

  $('#tab-remote').innerHTML = `
    <div class="grid-2">
      <div class="card">
        <h3>Maintenance Mode</h3>
        <div class="switch-row"><span>Enable Maintenance Lock</span><input id="rmMaintOn" type="checkbox" ${maint.enabled?'checked':''} /></div>
        <div class="field" style="margin-top:10px;"><label>Maintenance Title</label><input id="rmMaintTitle" value="${esc(maint.title)}" /></div>
        <div class="field"><label>Message Shown to Users</label><textarea id="rmMaintMsg">${esc(maint.message)}</textarea></div>
        <button id="btnSaveMaint" class="btn btn-danger btn-sm">Apply Maintenance Mode</button>
      </div>

      <div class="card">
        <h3>Remote Feature Toggles</h3>
        <div class="switch-row"><span>Daily Stories Section</span><input id="fStories" type="checkbox" ${feat.stories_enabled!==false?'checked':''} /></div>
        <div class="switch-row"><span>Sacred Books Section</span><input id="fBooks" type="checkbox" ${feat.books_enabled!==false?'checked':''} /></div>
        <div class="switch-row"><span>Voice Jaap Detector</span><input id="fVoice" type="checkbox" ${feat.voice_jaap_enabled!==false?'checked':''} /></div>
        <div class="switch-row"><span>Auto Jaap Mode</span><input id="fAuto" type="checkbox" ${feat.auto_jaap_enabled!==false?'checked':''} /></div>
        <div class="switch-row"><span>Next Day Welcome Popup</span><input id="fWelcome" type="checkbox" ${feat.welcome_popup_enabled!==false?'checked':''} /></div>
        <div class="switch-row"><span>Story Audio Reader (TTS)</span><input id="fTts" type="checkbox" ${feat.story_tts_enabled!==false?'checked':''} /></div>
        <button id="btnSaveFeatures" class="btn btn-primary btn-sm" style="margin-top:12px;">Publish Feature Flags</button>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <h3>Home Content & Featured Bhav</h3>
        <div class="field" style="margin-top:10px;"><label>Header Subtitle</label><input id="hSub" value="${esc(home.header_subtitle)}" /></div>
        <div class="field"><label>Featured Bhav Quote</label><textarea id="hQuote">${esc(home.featured_quote)}</textarea></div>
        <div class="field"><label>Quote Author</label><input id="hAuthor" value="${esc(home.featured_quote_author)}" /></div>
        <button id="btnSaveHome" class="btn btn-primary btn-sm">Update Home Content</button>
      </div>

      <div class="card">
        <h3>App Announcement Banner</h3>
        <div class="switch-row"><span>Show Announcement Banner in App</span><input id="aOn" type="checkbox" ${ann.enabled?'checked':''} /></div>
        <div class="field" style="margin-top:10px;"><label>Banner Title</label><input id="aTitle" value="${esc(ann.title)}" /></div>
        <div class="field"><label>Banner Message</label><textarea id="aMsg">${esc(ann.message)}</textarea></div>
        <button id="btnSaveAnn" class="btn btn-primary btn-sm">Publish Announcement</button>
      </div>
    </div>

    <div class="card">
      <div class="row between"><h3>Story Categories & Daily Quota</h3></div>
      <table>
        <thead><tr><th>Category</th><th>Quota/Day</th><th>Enabled</th><th>Action</th></tr></thead>
        <tbody>
          ${data.categories.map((cat) => `
            <tr data-cat="${cat.id}">
              <td><input class="c-name" value="${esc(cat.name)}" /></td>
              <td style="width:110px;"><input class="c-quota" type="number" min="1" max="10" value="${cat.stories_quota}" /></td>
              <td style="width:90px;"><input class="c-en" type="checkbox" ${cat.enabled?'checked':''} /></td>
              <td><button class="btn btn-secondary btn-sm btn-save-cat">Save</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>

    <div class="card">
      <div class="row between">
        <h3>Book Content Manager (Custom Granth Verses)</h3>
        <button id="btnAddBookVerse" class="btn btn-primary btn-sm">+ Add Granth Verse</button>
      </div>
      <table style="margin-top:10px;">
        <thead><tr><th>Book ID</th><th>Label</th><th>Verse</th><th>Actions</th></tr></thead>
        <tbody>
          ${data.bookContents.length === 0 ? '<tr><td colspan="4" class="sub">No custom remote verses published yet.</td></tr>' : data.bookContents.map((b) => `
            <tr>
              <td>${esc(b.book_id)}</td>
              <td>${esc(b.label)}</td>
              <td>${esc(b.verse.slice(0, 90))}...</td>
              <td><button class="btn btn-danger btn-sm btn-del-book" data-id="${b.id}">Delete</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  $('#btnSaveMaint').addEventListener('click', async () => {
    await api('/api/admin/config/maintenance_mode', {
      method: 'PUT',
      body: JSON.stringify({ enabled: $('#rmMaintOn').checked, title: $('#rmMaintTitle').value, message: $('#rmMaintMsg').value })
    });
    toast('Maintenance mode updated');
    await renderRemote();
  });
  $('#btnSaveFeatures').addEventListener('click', async () => {
    await api('/api/admin/config/features', {
      method: 'PUT',
      body: JSON.stringify({
        stories_enabled: $('#fStories').checked,
        books_enabled: $('#fBooks').checked,
        voice_jaap_enabled: $('#fVoice').checked,
        auto_jaap_enabled: $('#fAuto').checked,
        welcome_popup_enabled: $('#fWelcome').checked,
        story_tts_enabled: $('#fTts').checked
      })
    });
    toast('Feature flags published to apps');
  });
  $('#btnSaveHome').addEventListener('click', async () => {
    await api('/api/admin/config/home_content', {
      method: 'PUT',
      body: JSON.stringify({ header_subtitle: $('#hSub').value, featured_quote: $('#hQuote').value, featured_quote_author: $('#hAuthor').value })
    });
    toast('Home content published');
  });
  $('#btnSaveAnn').addEventListener('click', async () => {
    await api('/api/admin/config/announcement', {
      method: 'PUT',
      body: JSON.stringify({ enabled: $('#aOn').checked, title: $('#aTitle').value, message: $('#aMsg').value })
    });
    toast('Announcement updated');
  });

  $$('[data-cat]').forEach((row) => {
    row.querySelector('.btn-save-cat').addEventListener('click', async () => {
      await api('/api/admin/categories', {
        method: 'POST',
        body: JSON.stringify({
          id: Number(row.dataset.cat),
          name: row.querySelector('.c-name').value,
          stories_quota: Number(row.querySelector('.c-quota').value),
          enabled: row.querySelector('.c-en').checked
        })
      });
      toast('Category updated');
    });
  });

  $('#btnAddBookVerse').addEventListener('click', () => {
    openModal(`
      <h3>Add Sacred Granth Verse</h3>
      <div class="field" style="margin-top:12px;"><label>Book</label><select id="bId">
        <option value="srimad_bhagavad_gita">Srimad Bhagavad Gita</option>
        <option value="ramcharitmanas">Shri Ramcharitmanas</option>
        <option value="hit_chaurasi">Shri Hit Chaurasi</option>
        <option value="naam_mahima">Premanand Ji Naam Mahima</option>
      </select></div>
      <div class="field"><label>Verse Label (e.g. Shlok 18 • Remote)</label><input id="bLbl" /></div>
      <div class="field"><label>Verse Text</label><textarea id="bVerse"></textarea></div>
      <div class="field"><label>Hindi Bhavarth / Meaning</label><textarea id="bMeaning"></textarea></div>
      <button id="bSave" class="btn btn-primary w-full">Publish Verse to Books Tab</button>
    `);
    $('#bSave').addEventListener('click', async () => {
      await api('/api/admin/books', {
        method: 'POST',
        body: JSON.stringify({ book_id: $('#bId').value, label: $('#bLbl').value, verse: $('#bVerse').value, meaning: $('#bMeaning').value })
      });
      closeModal();
      toast('Granth verse published');
      await renderRemote();
    });
  });
  $$('.btn-del-book').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/books/${b.dataset.id}`, { method: 'DELETE' });
    toast('Removed verse');
    await renderRemote();
  }));
}

async function renderNotifications() {
  const data = await api('/api/admin/config');
  $('#tab-notifications').innerHTML = `
    <div class="card">
      <h3>Publish Push-Sync App Notification</h3>
      <div class="grid-2" style="margin-top:10px;">
        <div class="field"><label>Notification Title</label><input id="nTitle" placeholder="e.g. Aaj ki 40 nayi kathayein padhein!" /></div>
        <div class="field"><label>Category</label><input id="nCat" value="Sadhana" /></div>
      </div>
      <div class="field"><label>Message Body</label><textarea id="nBody" placeholder="Notification message..."></textarea></div>
      <button id="btnSendNotif" class="btn btn-primary btn-sm">Publish Notification</button>
    </div>

    <div class="card">
      <h3>Published Notifications</h3>
      <table>
        <thead><tr><th>Title & Message</th><th>Status</th><th>Created</th><th>Action</th></tr></thead>
        <tbody>
          ${data.notifications.map((n) => `
            <tr>
              <td><strong>${esc(n.title)}</strong><br><small class="sub">${esc(n.body)}</small></td>
              <td><span class="badge ${n.active?'badge-green':'badge-grey'}">${n.active?'ACTIVE':'PAUSED'}</span></td>
              <td>${fmtTime(n.created_at)}</td>
              <td class="row">
                <button class="btn btn-secondary btn-sm btn-tog-n" data-id="${n.id}" data-act="${n.active?0:1}">${n.active?'Pause':'Activate'}</button>
                <button class="btn btn-danger btn-sm btn-del-n" data-id="${n.id}">Delete</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;

  $('#btnSendNotif').addEventListener('click', async () => {
    await api('/api/admin/notifications', {
      method: 'POST',
      body: JSON.stringify({ title: $('#nTitle').value, category: $('#nCat').value, body: $('#nBody').value })
    });
    toast('Notification published to sync feed');
    await renderNotifications();
  });
  $$('.btn-tog-n').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/notifications/${b.dataset.id}`, { method: 'PUT', body: JSON.stringify({ active: b.dataset.act === '1' }) });
    await renderNotifications();
  }));
  $$('.btn-del-n').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/notifications/${b.dataset.id}`, { method: 'DELETE' });
    await renderNotifications();
  }));
}

async function renderSecurity() {
  const audit = await api('/api/admin/audit');
  let usersHtml = '<p class="sub">Admin list visible to Super Admin only.</p>';
  if (state.admin.role === 'super_admin') {
    const users = await api('/api/admin/users');
    usersHtml = `
      <div class="row between"><h3>Role-Based Admin Accounts</h3><button id="btnAddAdmin" class="btn btn-primary btn-sm">+ Create Admin</button></div>
      <table style="margin-top:10px;">
        <thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Last Login</th><th>Toggle</th></tr></thead>
        <tbody>
          ${users.admins.map((u) => `
            <tr>
              <td><strong>${esc(u.username)}</strong></td>
              <td><span class="badge badge-gold">${esc(u.role)}</span></td>
              <td><span class="badge ${u.active?'badge-green':'badge-red'}">${u.active?'ACTIVE':'DISABLED'}</span></td>
              <td>${fmtTime(u.last_login_at)}</td>
              <td><button class="btn btn-secondary btn-sm btn-tog-adm" data-id="${u.id}" data-act="${u.active?0:1}">${u.active?'Disable':'Enable'}</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  $('#tab-security').innerHTML = `
    <div class="card">${usersHtml}</div>
    <div class="card">
      <h3>Immutable Admin Activity Logs</h3>
      <table>
        <thead><tr><th>Admin</th><th>Role</th><th>Action</th><th>Target</th><th>Details</th><th>Time</th></tr></thead>
        <tbody>
          ${audit.logs.map((l) => `<tr><td>${esc(l.admin_username)}</td><td>${esc(l.role)}</td><td>${esc(l.action)}</td><td>${esc(l.target)}</td><td><small>${esc(l.details)}</small></td><td>${fmtTime(l.created_at)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  `;

  const addBtn = $('#btnAddAdmin');
  if (addBtn) {
    addBtn.addEventListener('click', () => {
      openModal(`
        <h3>Create Admin Account</h3>
        <div class="field" style="margin-top:12px;"><label>Username</label><input id="naUser" /></div>
        <div class="field"><label>Password (min 6 chars)</label><input id="naPass" type="password" /></div>
        <div class="field"><label>Role</label><select id="naRole"><option value="editor">editor</option><option value="viewer">viewer</option><option value="super_admin">super_admin</option></select></div>
        <button id="naSave" class="btn btn-primary w-full">Create Account</button>
      `);
      $('#naSave').addEventListener('click', async () => {
        try {
          await api('/api/admin/users', { method: 'POST', body: JSON.stringify({ username: $('#naUser').value, password: $('#naPass').value, role: $('#naRole').value }) });
          closeModal();
          toast('Admin user created');
          await renderSecurity();
        } catch (e) { toast(e.message, true); }
      });
    });
  }
  $$('.btn-tog-adm').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/admin/users/${b.dataset.id}`, { method: 'PUT', body: JSON.stringify({ active: b.dataset.act === '1' }) });
    await renderSecurity();
  }));
}

checkSession();
