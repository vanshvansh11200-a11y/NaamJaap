import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  maskSecretHint,
  resolveMasterKey
} from './security.js';

export const DEFAULT_CATEGORIES = [
  { name: 'Bhakti Stories', description: 'Devotion, faith & surrender stories', quota: 4 },
  { name: 'Premanand Maharaj Ji Stories', description: 'Vrindavan Rasik Sant teachings & Radha Naam', quota: 4 },
  { name: 'Shri Krishna Leela', description: 'Divine leelas of Shri Krishna', quota: 4 },
  { name: 'Radha Rani Stories', description: 'Kripa & karuna of Kishori Ji', quota: 4 },
  { name: 'Ramayan Stories', description: 'Maryada Purushottam Shri Ram ideals', quota: 4 },
  { name: 'Mahabharat Stories', description: 'Dharma, Gita wisdom & heroic episodes', quota: 4 },
  { name: 'Motivational Stories', description: 'Inner strength & perseverance', quota: 4 },
  { name: 'Moral Stories', description: 'Truth, humility, seva & ethics', quota: 4 },
  { name: 'Sant Mahapurush Stories', description: 'Inspiring lives of Indian saints', quota: 4 },
  { name: 'Spiritual Stories', description: 'Meditation, peace & awakening', quota: 4 }
];

export function todayDateKey() {
  return new Date().toISOString().slice(0, 10);
}

export function normalizeTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function buildStoryId(dateKey, category, title) {
  const cleanDate = String(dateKey || todayDateKey()).replace(/[^0-9-]/g, '');
  const slug = String(category || 'katha')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 18);
  const norm = normalizeTitle(title);
  let hash = 2166136261;
  for (let i = 0; i < norm.length; i++) {
    hash ^= norm.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${cleanDate}_${slug}_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export class MasterDatabase {
  constructor(dataDir, env = process.env) {
    this.dataDir = path.resolve(dataDir || './data');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.masterKey = resolveMasterKey(env, this.dataDir);
    this.dbPath = path.join(this.dataDir, 'naamjaap_master.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this._createSchema();
    this._seedDefaults(env);
  }

  _createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'editor',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        last_login_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash TEXT PRIMARY KEY,
        admin_id INTEGER NOT NULL,
        role TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_providers (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        is_primary INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 10,
        model TEXT NOT NULL,
        available_models_json TEXT NOT NULL DEFAULT '[]',
        temperature REAL NOT NULL DEFAULT 0.85,
        max_tokens INTEGER NOT NULL DEFAULT 2200,
        daily_limit INTEGER NOT NULL DEFAULT 120,
        encrypted_api_key TEXT NOT NULL DEFAULT '',
        key_hint TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'UNCONFIGURED',
        last_error TEXT NOT NULL DEFAULT '',
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS ai_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        ai_enabled INTEGER NOT NULL DEFAULT 1,
        daily_story_target INTEGER NOT NULL DEFAULT 40,
        stories_per_category INTEGER NOT NULL DEFAULT 4,
        default_language TEXT NOT NULL DEFAULT 'Hinglish',
        system_prompt_style TEXT NOT NULL DEFAULT 'Warm, devotional, uplifting, original narratives with clear moral lessons.',
        generation_cron_hour INTEGER NOT NULL DEFAULT 5,
        auto_publish_stories INTEGER NOT NULL DEFAULT 1,
        last_successful_run INTEGER NOT NULL DEFAULT 0,
        next_scheduled_run INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS ai_usage_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        provider_id TEXT NOT NULL,
        model TEXT NOT NULL,
        purpose TEXT NOT NULL,
        status TEXT NOT NULL,
        stories_generated INTEGER NOT NULL DEFAULT 0,
        tokens_est INTEGER NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        error_msg TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        description TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        stories_quota INTEGER NOT NULL DEFAULT 4
      );

      CREATE TABLE IF NOT EXISTS stories (
        id TEXT PRIMARY KEY,
        date_key TEXT NOT NULL,
        title TEXT NOT NULL,
        title_norm TEXT NOT NULL,
        category TEXT NOT NULL,
        deity_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL,
        moral TEXT NOT NULL DEFAULT '',
        thumbnail TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'Hinglish',
        source_model TEXT NOT NULL DEFAULT 'manual-json',
        status TEXT NOT NULL DEFAULT 'published',
        is_featured INTEGER NOT NULL DEFAULT 0,
        edited_by_admin TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_stories_title_norm ON stories(title_norm);
      CREATE INDEX IF NOT EXISTS idx_stories_date_status ON stories(date_key, status, category);

      CREATE TABLE IF NOT EXISTS deleted_story_ids (
        story_id TEXT PRIMARY KEY,
        deleted_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sync_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        sync_version INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS book_contents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id TEXT NOT NULL,
        label TEXT NOT NULL,
        verse TEXT NOT NULL,
        meaning TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Sadhana',
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_clients (
        client_id TEXT PRIMARY KEY,
        app_version TEXT NOT NULL DEFAULT '',
        language TEXT NOT NULL DEFAULT 'Hinglish',
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL,
        total_syncs INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        admin_username TEXT NOT NULL,
        role TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL DEFAULT '',
        details TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
    `);

    // Safe additive column migration for existing DBs
    const cols = new Set(this.db.prepare('PRAGMA table_info(stories)').all().map((c) => c.name));
    if (!cols.has('deity_name')) this.db.exec("ALTER TABLE stories ADD COLUMN deity_name TEXT NOT NULL DEFAULT ''");
    if (!cols.has('description')) this.db.exec("ALTER TABLE stories ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (!cols.has('thumbnail')) this.db.exec("ALTER TABLE stories ADD COLUMN thumbnail TEXT NOT NULL DEFAULT ''");
  }

  _seedDefaults(env) {
    const now = Date.now();

    // 1. Admin account seed
    const adminCount = this.db.prepare('SELECT COUNT(*) AS c FROM admins').get().c;
    if (adminCount === 0) {
      const username = (env.ADMIN_USERNAME || 'admin').trim();
      const password = (env.ADMIN_PASSWORD || 'NaamJaap@2026').trim();
      this.db.prepare(
        'INSERT INTO admins (username, password_hash, role, active, created_at) VALUES (?, ?, ?, 1, ?)'
      ).run(username, hashPassword(password), 'super_admin', now);
    }

    // 2. Sync meta seed
    const metaRow = this.db.prepare('SELECT id FROM sync_meta WHERE id = 1').get();
    if (!metaRow) {
      this.db.prepare('INSERT INTO sync_meta (id, sync_version, updated_at) VALUES (1, 1, ?)').run(now);
    }

    // 3. AI global settings seed
    const aiSet = this.db.prepare('SELECT id FROM ai_settings WHERE id = 1').get();
    if (!aiSet) {
      this.db.prepare(
        `INSERT INTO ai_settings (id, ai_enabled, daily_story_target, stories_per_category, default_language,
          generation_cron_hour, auto_publish_stories, next_scheduled_run, updated_at)
         VALUES (1, 1, 40, 4, 'Hinglish', 5, 1, ?, ?)`
      ).run(this._computeNextCronTs(5), now);
    }

    // 4. AI providers seed
    const providers = [
      {
        id: 'gemini',
        display_name: 'Google Gemini (Primary)',
        enabled: 1,
        is_primary: 1,
        priority: 1,
        model: 'gemini-3-flash-preview',
        models: ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-pro-latest'],
        envKey: env.GEMINI_API_KEY
      },
      {
        id: 'openai',
        display_name: 'OpenAI ChatGPT',
        enabled: env.OPENAI_API_KEY ? 1 : 0,
        is_primary: 0,
        priority: 2,
        model: 'gpt-4o-mini',
        models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
        envKey: env.OPENAI_API_KEY
      },
      {
        id: 'groq',
        display_name: 'Groq Free Tier',
        enabled: 1,
        is_primary: 0,
        priority: 3,
        model: 'llama-3.3-70b-versatile',
        models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'mixtral-8x7b-32768'],
        envKey: env.GROQ_API_KEY
      },
      {
        id: 'openrouter',
        display_name: 'OpenRouter Free Models',
        enabled: 1,
        is_primary: 0,
        priority: 4,
        model: 'meta-llama/llama-3.3-70b-instruct:free',
        models: ['meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-3-27b-it:free'],
        envKey: env.OPENROUTER_API_KEY
      },
      {
        id: 'huggingface',
        display_name: 'HuggingFace Inference Router',
        enabled: 1,
        is_primary: 0,
        priority: 5,
        model: 'Qwen/Qwen2.5-72B-Instruct',
        models: ['Qwen/Qwen2.5-72B-Instruct', 'meta-llama/Llama-3.3-70B-Instruct'],
        envKey: env.HUGGINGFACE_API_KEY
      }
    ];

    const insertProv = this.db.prepare(
      `INSERT OR IGNORE INTO ai_providers
       (id, display_name, enabled, is_primary, priority, model, available_models_json,
        encrypted_api_key, key_hint, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of providers) {
      const rawKey = (p.envKey || '').trim();
      const enc = rawKey ? encryptSecret(rawKey, this.masterKey) : '';
      const hint = rawKey ? maskSecretHint(rawKey) : '';
      const st = rawKey ? 'READY' : 'UNCONFIGURED';
      insertProv.run(
        p.id,
        p.display_name,
        p.enabled,
        p.is_primary,
        p.priority,
        p.model,
        JSON.stringify(p.models),
        enc,
        hint,
        st,
        now
      );
    }

    // 5. Categories seed (10)
    const insertCat = this.db.prepare(
      'INSERT OR IGNORE INTO categories (name, description, enabled, sort_order, stories_quota) VALUES (?, ?, 1, ?, ?)'
    );
    DEFAULT_CATEGORIES.forEach((c, idx) => {
      insertCat.run(c.name, c.description, idx + 1, c.quota);
    });

    // 6. Remote app config defaults
    const defaults = {
      maintenance_mode: {
        enabled: false,
        title: 'Scheduled Sadhana Maintenance',
        message: 'Seva update is in progress. Please check back in a few minutes — your Jaap counts remain safely saved.'
      },
      features: {
        stories_enabled: true,
        books_enabled: true,
        voice_jaap_enabled: true,
        auto_jaap_enabled: true,
        welcome_popup_enabled: true,
        story_tts_enabled: true
      },
      home_content: {
        header_subtitle: 'Shri Radha Naam Sadhana',
        daily_banner_title: '',
        featured_quote: 'Radha Naam hi saare sadhanon ka saar hai; har shwas mein Prem aur Shanti basaaye rakhein.',
        featured_quote_author: 'Shri Hit Premanand Ji'
      },
      announcement: {
        enabled: false,
        id: 'ann_default',
        title: 'Nitya Sankirtan',
        message: '40 fresh devotional stories updated daily in the Story section.',
        type: 'info',
        updated_at: now
      }
    };

    const insertCfg = this.db.prepare(
      'INSERT OR IGNORE INTO app_config (key, value_json, updated_at) VALUES (?, ?, ?)'
    );
    for (const [k, v] of Object.entries(defaults)) {
      insertCfg.run(k, JSON.stringify(v), now);
    }
  }

  _computeNextCronTs(hour) {
    const d = new Date();
    d.setHours(Number(hour) || 5, 0, 0, 0);
    if (d.getTime() <= Date.now()) {
      d.setDate(d.getDate() + 1);
    }
    return d.getTime();
  }

  bumpSyncVersion() {
    const now = Date.now();
    this.db.prepare('UPDATE sync_meta SET sync_version = sync_version + 1, updated_at = ? WHERE id = 1').run(now);
    return this.getSyncVersion();
  }

  getSyncVersion() {
    const row = this.db.prepare('SELECT sync_version FROM sync_meta WHERE id = 1').get();
    return row ? row.sync_version : 1;
  }

  logAudit(adminUsername, role, action, target = '', details = '') {
    this.db.prepare(
      'INSERT INTO audit_logs (admin_username, role, action, target, details, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(String(adminUsername || 'system'), String(role || 'system'), String(action), String(target), String(details), Date.now());
  }

  // --- Admin Auth & Users ---
  getAdminByUsername(username) {
    return this.db.prepare('SELECT * FROM admins WHERE username = ?').get(String(username || '').trim());
  }

  getAdminById(id) {
    return this.db.prepare('SELECT id, username, role, active, created_at, last_login_at FROM admins WHERE id = ?').get(id);
  }

  listAdmins() {
    return this.db.prepare('SELECT id, username, role, active, created_at, last_login_at FROM admins ORDER BY id ASC').all();
  }

  createAdmin({ username, password, role }) {
    const now = Date.now();
    this.db.prepare(
      'INSERT INTO admins (username, password_hash, role, active, created_at) VALUES (?, ?, ?, 1, ?)'
    ).run(username.trim(), hashPassword(password), role, now);
    return this.getAdminByUsername(username);
  }

  updateAdmin(id, { role, active, password }) {
    if (password && password.trim().length >= 6) {
      this.db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(password.trim()), id);
    }
    if (role) {
      this.db.prepare('UPDATE admins SET role = ? WHERE id = ?').run(role, id);
    }
    if (typeof active === 'boolean') {
      this.db.prepare('UPDATE admins SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    }
    return this.getAdminById(id);
  }

  saveSession(tokenHash, adminId, role, ip, ttlMs = 7 * 24 * 60 * 60 * 1000) {
    const now = Date.now();
    this.db.prepare('UPDATE admins SET last_login_at = ? WHERE id = ?').run(now, adminId);
    this.db.prepare(
      'INSERT OR REPLACE INTO admin_sessions (token_hash, admin_id, role, ip, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(tokenHash, adminId, role, ip || '', now, now + ttlMs);
  }

  getValidSession(tokenHash) {
    const row = this.db.prepare(
      `SELECT s.*, a.username, a.active AS admin_active
       FROM admin_sessions s
       JOIN admins a ON a.id = s.admin_id
       WHERE s.token_hash = ?`
    ).get(tokenHash);
    if (!row || !row.admin_active || row.expires_at < Date.now()) {
      if (row) this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return row;
  }

  deleteSession(tokenHash) {
    this.db.prepare('DELETE FROM admin_sessions WHERE token_hash = ?').run(tokenHash);
  }

  // --- AI Settings & Providers ---
  getAiSettings() {
    return this.db.prepare('SELECT * FROM ai_settings WHERE id = 1').get();
  }

  updateAiSettings(patch) {
    const cur = this.getAiSettings();
    const cronHour = patch.generation_cron_hour !== undefined ? Math.max(0, Math.min(23, Number(patch.generation_cron_hour))) : cur.generation_cron_hour;
    const nextRun = patch.generation_cron_hour !== undefined ? this._computeNextCronTs(cronHour) : cur.next_scheduled_run;
    this.db.prepare(
      `UPDATE ai_settings SET
        ai_enabled = ?, daily_story_target = ?, stories_per_category = ?,
        default_language = ?, system_prompt_style = ?, generation_cron_hour = ?,
        auto_publish_stories = ?, next_scheduled_run = ?, updated_at = ?
       WHERE id = 1`
    ).run(
      patch.ai_enabled !== undefined ? (patch.ai_enabled ? 1 : 0) : cur.ai_enabled,
      patch.daily_story_target !== undefined ? Math.max(1, Math.min(100, Number(patch.daily_story_target))) : cur.daily_story_target,
      patch.stories_per_category !== undefined ? Math.max(1, Math.min(10, Number(patch.stories_per_category))) : cur.stories_per_category,
      patch.default_language || cur.default_language,
      patch.system_prompt_style !== undefined ? String(patch.system_prompt_style) : cur.system_prompt_style,
      cronHour,
      patch.auto_publish_stories !== undefined ? (patch.auto_publish_stories ? 1 : 0) : cur.auto_publish_stories,
      nextRun,
      Date.now()
    );
    return this.getAiSettings();
  }

  markSchedulerRun(nextTs) {
    const now = Date.now();
    this.db.prepare('UPDATE ai_settings SET last_successful_run = ?, next_scheduled_run = ?, updated_at = ? WHERE id = 1')
      .run(now, nextTs || this._computeNextCronTs(this.getAiSettings().generation_cron_hour), now);
  }

  listProvidersPublic() {
    const rows = this.db.prepare('SELECT * FROM ai_providers ORDER BY is_primary DESC, priority ASC').all();
    const todayStart = new Date(todayDateKey() + 'T00:00:00.000Z').getTime();
    return rows.map((r) => {
      const todayUsed = this.db.prepare(
        'SELECT COUNT(*) AS c FROM ai_usage_logs WHERE provider_id = ? AND created_at >= ?'
      ).get(r.id, todayStart).c;
      return {
        id: r.id,
        display_name: r.display_name,
        enabled: r.enabled === 1,
        is_primary: r.is_primary === 1,
        priority: r.priority,
        model: r.model,
        available_models: JSON.parse(r.available_models_json || '[]'),
        temperature: r.temperature,
        max_tokens: r.max_tokens,
        daily_limit: r.daily_limit,
        today_calls: todayUsed,
        has_key: Boolean(r.encrypted_api_key),
        key_hint: r.key_hint || '',
        status: r.status,
        last_error: r.last_error,
        updated_at: r.updated_at
      };
    });
  }

  getDecryptedEnabledProviders() {
    const rows = this.db.prepare(
      'SELECT * FROM ai_providers WHERE enabled = 1 ORDER BY is_primary DESC, priority ASC'
    ).all();
    const todayStart = new Date(todayDateKey() + 'T00:00:00.000Z').getTime();
    return rows
      .map((r) => {
        const apiKey = decryptSecret(r.encrypted_api_key, this.masterKey);
        const todayUsed = this.db.prepare(
          'SELECT COUNT(*) AS c FROM ai_usage_logs WHERE provider_id = ? AND created_at >= ?'
        ).get(r.id, todayStart).c;
        return {
          ...r,
          apiKey,
          todayUsed
        };
      })
      .filter((r) => Boolean(r.apiKey) && r.todayUsed < r.daily_limit);
  }

  getDecryptedProviderById(id) {
    const r = this.db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
    if (!r) return null;
    return {
      ...r,
      apiKey: decryptSecret(r.encrypted_api_key, this.masterKey)
    };
  }

  updateProvider(id, patch, allowKeyUpdate) {
    const cur = this.db.prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
    if (!cur) return null;
    const now = Date.now();

    if (patch.is_primary) {
      this.db.prepare('UPDATE ai_providers SET is_primary = 0').run();
    }

    let encKey = cur.encrypted_api_key;
    let hint = cur.key_hint;
    let status = cur.status;
    if (allowKeyUpdate && patch.api_key !== undefined) {
      const cleanKey = String(patch.api_key || '').trim();
      if (cleanKey) {
        encKey = encryptSecret(cleanKey, this.masterKey);
        hint = maskSecretHint(cleanKey);
        status = 'READY';
      } else if (patch.clear_key) {
        encKey = '';
        hint = '';
        status = 'UNCONFIGURED';
      }
    }
    const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : cur.enabled;
    if (!enabled) status = 'DISABLED';
    else if (encKey && status === 'DISABLED') status = 'READY';

    this.db.prepare(
      `UPDATE ai_providers SET
        enabled = ?, is_primary = ?, priority = ?, model = ?, temperature = ?,
        max_tokens = ?, daily_limit = ?, encrypted_api_key = ?, key_hint = ?,
        status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      enabled,
      patch.is_primary !== undefined ? (patch.is_primary ? 1 : 0) : cur.is_primary,
      patch.priority !== undefined ? Number(patch.priority) : cur.priority,
      patch.model ? String(patch.model).trim() : cur.model,
      patch.temperature !== undefined ? Number(patch.temperature) : cur.temperature,
      patch.max_tokens !== undefined ? Number(patch.max_tokens) : cur.max_tokens,
      patch.daily_limit !== undefined ? Number(patch.daily_limit) : cur.daily_limit,
      encKey,
      hint,
      status,
      now,
      id
    );
    return this.listProvidersPublic().find((p) => p.id === id);
  }

  recordAiUsage({ providerId, model, purpose, status, storiesGenerated = 0, tokensEst = 0, latencyMs = 0, errorMsg = '' }) {
    const now = Date.now();
    this.db.prepare(
      `INSERT INTO ai_usage_logs (provider_id, model, purpose, status, stories_generated, tokens_est, latency_ms, error_msg, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(providerId, model, purpose, status, storiesGenerated, tokensEst, latencyMs, String(errorMsg || '').slice(0, 300), now);

    this.db.prepare('UPDATE ai_providers SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
      .run(status === 'SUCCESS' ? 'READY' : 'ERROR', status === 'SUCCESS' ? '' : String(errorMsg || '').slice(0, 240), now, providerId);
  }

  // --- Categories & Stories ---
  listCategories(onlyEnabled = false) {
    const sql = onlyEnabled
      ? 'SELECT * FROM categories WHERE enabled = 1 ORDER BY sort_order ASC, id ASC'
      : 'SELECT * FROM categories ORDER BY sort_order ASC, id ASC';
    return this.db.prepare(sql).all().map((c) => ({ ...c, enabled: c.enabled === 1 }));
  }

  saveCategory(cat) {
    if (cat.id) {
      this.db.prepare('UPDATE categories SET name = ?, description = ?, enabled = ?, sort_order = ?, stories_quota = ? WHERE id = ?')
        .run(cat.name.trim(), cat.description || '', cat.enabled ? 1 : 0, Number(cat.sort_order || 1), Number(cat.stories_quota || 4), cat.id);
    } else {
      const maxOrder = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
      this.db.prepare('INSERT INTO categories (name, description, enabled, sort_order, stories_quota) VALUES (?, ?, 1, ?, ?)')
        .run(cat.name.trim(), cat.description || '', maxOrder + 1, Number(cat.stories_quota || 4));
    }
    this.bumpSyncVersion();
    return this.listCategories(false);
  }

  deleteCategory(id) {
    const res = this.db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    if (res.changes > 0) this.bumpSyncVersion();
    return res.changes > 0;
  }

  insertStoriesDedup(stories) {
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO stories
       (id, date_key, title, title_norm, category, deity_name, description, body, moral, thumbnail, language, source_model, status, is_featured, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    let inserted = 0;
    const now = Date.now();
    for (const s of stories) {
      const norm = normalizeTitle(s.title);
      if (!norm || !s.body || !s.category) continue;
      const id = s.id || buildStoryId(s.date_key, s.category, s.title);
      const res = stmt.run(
        id,
        s.date_key || todayDateKey(),
        s.title.trim(),
        norm,
        s.category,
        (s.deity_name || '').trim(),
        (s.description || '').trim(),
        s.body.trim(),
        (s.moral || '').trim(),
        (s.thumbnail || '').trim(),
        s.language || 'Hinglish',
        s.source_model || 'manual-json',
        s.status || 'published',
        s.is_featured ? 1 : 0,
        s.created_at || now,
        now
      );
      if (res.changes > 0) inserted++;
    }
    if (inserted > 0) this.bumpSyncVersion();
    return inserted;
  }

  importStoriesJsonBatch(stories, { updateExisting = false, adminUsername = 'admin' } = {}) {
    const now = Date.now();
    const existingCats = new Set(this.listCategories(false).map((c) => c.name));
    let maxSortOrder = this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM categories').get().m;
    const insertCatStmt = this.db.prepare(
      'INSERT OR IGNORE INTO categories (name, description, enabled, sort_order, stories_quota) VALUES (?, ?, 1, ?, 4)'
    );

    const findByNormStmt = this.db.prepare('SELECT id FROM stories WHERE title_norm = ?');
    const findByIdStmt = this.db.prepare('SELECT id FROM stories WHERE id = ?');
    const insertStmt = this.db.prepare(
      `INSERT INTO stories
       (id, date_key, title, title_norm, category, deity_name, description, body, moral, thumbnail, language, source_model, status, is_featured, edited_by_admin, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
    );
    const updateStmt = this.db.prepare(
      `UPDATE stories
       SET title = ?, date_key = ?, category = ?, deity_name = ?, description = ?, body = ?, moral = ?, thumbnail = ?, language = ?, source_model = ?, status = ?, edited_by_admin = ?, updated_at = ?
       WHERE id = ?`
    );

    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    const categoriesAdded = [];

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const s of stories) {
        if (!existingCats.has(s.category)) {
          maxSortOrder++;
          insertCatStmt.run(s.category, `${s.deity_name || 'Devotional'} stories`, maxSortOrder);
          existingCats.add(s.category);
          categoriesAdded.push(s.category);
        }

        const existing = findByNormStmt.get(s.title_norm) || findByIdStmt.get(s.id);
        if (existing) {
          if (updateExisting) {
            updateStmt.run(
              s.title,
              s.date_key,
              s.category,
              s.deity_name || '',
              s.description || '',
              s.body,
              s.moral || '',
              s.thumbnail || '',
              s.language || 'Hinglish',
              'manual-json',
              s.status || 'published',
              adminUsername,
              now,
              existing.id
            );
            updated++;
          } else {
            skipped++;
          }
        } else {
          insertStmt.run(
            s.id,
            s.date_key,
            s.title,
            s.title_norm,
            s.category,
            s.deity_name || '',
            s.description || '',
            s.body,
            s.moral || '',
            s.thumbnail || '',
            s.language || 'Hinglish',
            'manual-json',
            s.status || 'published',
            adminUsername,
            now + inserted,
            now
          );
          inserted++;
        }
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }

    if (inserted > 0 || updated > 0 || categoriesAdded.length > 0) {
      this.bumpSyncVersion();
    }
    return {
      inserted,
      updated,
      skipped,
      categoriesAdded,
      syncVersion: this.getSyncVersion()
    };
  }

  getAllKnownTitles(limit = 600) {
    return this.db.prepare('SELECT title FROM stories ORDER BY created_at DESC LIMIT ?')
      .all(limit)
      .map((r) => r.title);
  }

  getDateCategoryCounts(dateKey, statusFilter = null) {
    const rows = statusFilter
      ? this.db.prepare('SELECT category, COUNT(*) AS c FROM stories WHERE date_key = ? AND status = ? GROUP BY category').all(dateKey, statusFilter)
      : this.db.prepare('SELECT category, COUNT(*) AS c FROM stories WHERE date_key = ? GROUP BY category').all(dateKey);
    const map = {};
    for (const r of rows) map[r.category] = r.c;
    return map;
  }

  listStoriesAdmin({ dateKey = '', category = '', status = '', search = '', limit = 150 } = {}) {
    const clauses = [];
    const args = [];
    if (dateKey) { clauses.push('date_key = ?'); args.push(dateKey); }
    if (category) { clauses.push('category = ?'); args.push(category); }
    if (status) { clauses.push('status = ?'); args.push(status); }
    if (search) {
      clauses.push('(title LIKE ? OR body LIKE ? OR category LIKE ?)');
      const like = `%${search.trim()}%`;
      args.push(like, like, like);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    args.push(Math.min(500, Math.max(1, Number(limit) || 150)));
    return this.db.prepare(`SELECT * FROM stories ${where} ORDER BY date_key DESC, created_at DESC LIMIT ?`).all(...args);
  }

  updateStoryAdmin(id, patch, adminUsername) {
    const cur = this.db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
    if (!cur) return null;
    const title = patch.title ? patch.title.trim() : cur.title;
    this.db.prepare(
      `UPDATE stories SET title = ?, title_norm = ?, category = ?, deity_name = ?, description = ?, body = ?, moral = ?, thumbnail = ?, status = ?, is_featured = ?, edited_by_admin = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      title,
      normalizeTitle(title),
      patch.category || cur.category,
      patch.deity_name !== undefined ? String(patch.deity_name).trim() : (cur.deity_name || ''),
      patch.description !== undefined ? String(patch.description).trim() : (cur.description || ''),
      patch.body ? patch.body.trim() : cur.body,
      patch.moral !== undefined ? String(patch.moral).trim() : cur.moral,
      patch.thumbnail !== undefined ? String(patch.thumbnail).trim() : (cur.thumbnail || ''),
      patch.status || cur.status,
      patch.is_featured !== undefined ? (patch.is_featured ? 1 : 0) : cur.is_featured,
      adminUsername || 'admin',
      Date.now(),
      id
    );
    this.bumpSyncVersion();
    return this.db.prepare('SELECT * FROM stories WHERE id = ?').get(id);
  }

  deleteStoryAdmin(id) {
    const res = this.db.prepare('DELETE FROM stories WHERE id = ?').run(id);
    if (res.changes > 0) {
      this.db.prepare('INSERT OR REPLACE INTO deleted_story_ids (story_id, deleted_at) VALUES (?, ?)').run(id, Date.now());
      this.bumpSyncVersion();
    }
    return res.changes > 0;
  }

  // --- Remote App Config, Books, Notifications, Clients ---
  getAllAppConfig() {
    const rows = this.db.prepare('SELECT key, value_json FROM app_config').all();
    const out = {};
    for (const r of rows) {
      try { out[r.key] = JSON.parse(r.value_json); } catch { out[r.key] = {}; }
    }
    return out;
  }

  setAppConfigKey(key, valueObj) {
    const now = Date.now();
    this.db.prepare('INSERT OR REPLACE INTO app_config (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(key, JSON.stringify(valueObj), now);
    this.bumpSyncVersion();
    return valueObj;
  }

  listBookContents(onlyEnabled = false) {
    const sql = onlyEnabled
      ? 'SELECT * FROM book_contents WHERE enabled = 1 ORDER BY book_id ASC, sort_order ASC, id ASC'
      : 'SELECT * FROM book_contents ORDER BY book_id ASC, sort_order ASC, id ASC';
    return this.db.prepare(sql).all().map((b) => ({ ...b, enabled: b.enabled === 1 }));
  }

  saveBookContent(item) {
    const now = Date.now();
    if (item.id) {
      this.db.prepare(
        'UPDATE book_contents SET book_id = ?, label = ?, verse = ?, meaning = ?, enabled = ?, sort_order = ?, updated_at = ? WHERE id = ?'
      ).run(item.book_id, item.label, item.verse, item.meaning, item.enabled ? 1 : 0, Number(item.sort_order || 1), now, item.id);
    } else {
      this.db.prepare(
        'INSERT INTO book_contents (book_id, label, verse, meaning, enabled, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)'
      ).run(item.book_id, item.label, item.verse, item.meaning, Number(item.sort_order || 1), now, now);
    }
    this.bumpSyncVersion();
    return this.listBookContents(false);
  }

  deleteBookContent(id) {
    const res = this.db.prepare('DELETE FROM book_contents WHERE id = ?').run(id);
    if (res.changes > 0) this.bumpSyncVersion();
    return res.changes > 0;
  }

  listNotifications(onlyActive = false) {
    const sql = onlyActive
      ? 'SELECT * FROM notifications WHERE active = 1 ORDER BY created_at DESC LIMIT 20'
      : 'SELECT * FROM notifications ORDER BY created_at DESC LIMIT 50';
    return this.db.prepare(sql).all().map((n) => ({ ...n, active: n.active === 1 }));
  }

  createNotification({ title, body, category }) {
    const now = Date.now();
    const res = this.db.prepare(
      'INSERT INTO notifications (title, body, category, active, created_at) VALUES (?, ?, ?, 1, ?)'
    ).run(title.trim(), body.trim(), category || 'Sadhana', now);
    this.bumpSyncVersion();
    return this.db.prepare('SELECT * FROM notifications WHERE id = ?').get(res.lastInsertRowid);
  }

  toggleNotification(id, active) {
    this.db.prepare('UPDATE notifications SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    this.bumpSyncVersion();
  }

  deleteNotification(id) {
    const res = this.db.prepare('DELETE FROM notifications WHERE id = ?').run(id);
    if (res.changes > 0) this.bumpSyncVersion();
    return res.changes > 0;
  }

  recordClientSync(clientId, appVersion = '', language = 'Hinglish') {
    if (!clientId) return;
    const now = Date.now();
    const cur = this.db.prepare('SELECT client_id FROM app_clients WHERE client_id = ?').get(clientId);
    if (cur) {
      this.db.prepare(
        'UPDATE app_clients SET app_version = ?, language = ?, last_seen_at = ?, total_syncs = total_syncs + 1 WHERE client_id = ?'
      ).run(appVersion, language, now, clientId);
    } else {
      this.db.prepare(
        'INSERT INTO app_clients (client_id, app_version, language, first_seen_at, last_seen_at, total_syncs) VALUES (?, ?, ?, ?, ?, 1)'
      ).run(clientId, appVersion, language, now, now);
    }
  }

  getOverviewMetrics() {
    const today = todayDateKey();
    const now = Date.now();
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    const todayStart = new Date(today + 'T00:00:00.000Z').getTime();

    const totalUsers = this.db.prepare('SELECT COUNT(*) AS c FROM app_clients').get().c;
    const activeUsers = this.db.prepare('SELECT COUNT(*) AS c FROM app_clients WHERE last_seen_at >= ?').get(oneDayAgo).c;
    const totalStories = this.db.prepare("SELECT COUNT(*) AS c FROM stories WHERE status = 'published'").get().c;
    const pendingStories = this.db.prepare("SELECT COUNT(*) AS c FROM stories WHERE status = 'pending'").get().c;
    const todayStories = this.db.prepare("SELECT COUNT(*) AS c FROM stories WHERE date_key = ? AND status = 'published'").get(today).c;

    const apiCallsToday = this.db.prepare('SELECT COUNT(*) AS c FROM ai_usage_logs WHERE created_at >= ?').get(todayStart).c;
    const apiErrorsToday = this.db.prepare("SELECT COUNT(*) AS c FROM ai_usage_logs WHERE created_at >= ? AND status = 'ERROR'").get(todayStart).c;
    const tokensToday = this.db.prepare('SELECT COALESCE(SUM(tokens_est), 0) AS s FROM ai_usage_logs WHERE created_at >= ?').get(todayStart).s;

    const aiSettings = this.getAiSettings();
    const providers = this.listProvidersPublic();
    const primary = providers.find((p) => p.is_primary) || providers[0];
    const recentErrors = this.db.prepare(
      "SELECT * FROM ai_usage_logs WHERE status = 'ERROR' ORDER BY created_at DESC LIMIT 10"
    ).all();
    const recentAudit = this.db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 15').all();

    return {
      totalUsers,
      activeUsers,
      totalStories,
      pendingStories,
      todayStories,
      dailyTarget: aiSettings.daily_story_target,
      aiEnabled: aiSettings.ai_enabled === 1,
      primaryProvider: primary ? { id: primary.id, name: primary.display_name, model: primary.model, status: primary.status } : null,
      apiCallsToday,
      apiErrorsToday,
      tokensToday,
      lastSuccessfulUpdate: aiSettings.last_successful_run,
      nextScheduledGeneration: aiSettings.next_scheduled_run,
      syncVersion: this.getSyncVersion(),
      maintenanceEnabled: Boolean(this.getAllAppConfig().maintenance_mode?.enabled),
      systemHealth: {
        database: 'HEALTHY',
        scheduler: aiSettings.ai_enabled === 1 ? 'ACTIVE' : 'PAUSED',
        primaryAi: primary ? primary.status : 'UNCONFIGURED'
      },
      recentErrors,
      recentAudit
    };
  }

  getAppBootstrapPayload({ language = 'Hinglish', sinceVersion = 0, limitStories = 1000 } = {}) {
    const syncVersion = this.getSyncVersion();
    const config = this.getAllAppConfig();
    const categories = this.listCategories(true).map((c) => c.name);
    const stories = this.db.prepare(
      `SELECT id, date_key, category, deity_name, description, title, body, moral, thumbnail, language, source_model, created_at
       FROM stories
       WHERE status = 'published'
       ORDER BY date_key DESC, created_at DESC
       LIMIT ?`
    ).all(limitStories);
    const deletedIds = this.db.prepare(
      `SELECT story_id FROM deleted_story_ids
       UNION
       SELECT id AS story_id FROM stories WHERE status = 'rejected'
       LIMIT 300`
    )
      .all()
      .map((r) => r.story_id);

    return {
      syncVersion,
      changed: Number(sinceVersion) !== syncVersion,
      serverTime: Date.now(),
      todayDate: todayDateKey(),
      defaultLanguage: language,
      config,
      categories,
      stories,
      deletedStoryIds: deletedIds,
      bookContents: this.listBookContents(true),
      notifications: this.listNotifications(true)
    };
  }
}
