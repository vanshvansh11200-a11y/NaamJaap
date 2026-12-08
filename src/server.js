import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  generateBookShloksWithBackend,
  testSingleProvider
} from './aiEngine.js';
import { MasterDatabase, buildStoryId, todayDateKey } from './db.js';
import {
  LoginRateLimiter,
  createSessionToken,
  hasPermission,
  hashToken,
  parseCookies,
  verifyPassword
} from './security.js';
import { parseAndValidateStoryJson } from './storyJson.js';

export function loadDotEnv(envFile) {
  if (!envFile || !fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq <= 0) continue;
    const k = t.slice(0, eq).trim();
    const v = t.slice(eq + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(JSON.stringify(data));
}

function sendFile(res, filePath, contentType) {
  const data = fs.readFileSync(filePath);
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache'
  });
  res.end(data);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 10_000_000) throw new Error('Payload too large');
    chunks.push(c);
  }
  const txt = Buffer.concat(chunks).toString('utf8').trim();
  return txt ? JSON.parse(txt) : {};
}

function getClientIp(req, trustProxy = false) {
  if (trustProxy) {
    const xf = req.headers['x-forwarded-for'];
    if (xf) return String(xf).split(',')[0].trim();
  }
  return req.socket?.remoteAddress || '127.0.0.1';
}

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https:; " +
    "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
};

function extractAdminSessionToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice('Bearer '.length).trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies.nj_admin_session || '';
}

export function createMasterServer({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.resolve(__dirname, '..', 'public');
  const db = new MasterDatabase(
    env.DATA_DIR || (env.RENDER === 'true' ? '/var/data' : './data'),
    env
  );
  const limiter = new LoginRateLimiter(12, 10 * 60 * 1000);
  const userLimiter = new LoginRateLimiter(8, 10 * 60 * 1000);
  const trustProxy = String(env.TRUST_PROXY || '').toLowerCase() === 'true'
    || env.NODE_ENV === 'production'
    || env.RENDER === 'true';
  const secureCookies = String(env.COOKIE_SECURE || '').toLowerCase() !== 'false'
    && (env.NODE_ENV === 'production'
      || env.RENDER === 'true'
      || /^https:/i.test(env.PUBLIC_ORIGIN || ''));

  function adminSessionCookie(value, maxAgeSeconds) {
    return `nj_admin_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`
      + (secureCookies ? '; Secure' : '');
  }

  function requireAdmin(req, res, perm) {
    const token = extractAdminSessionToken(req);
    if (!token) {
      sendJson(res, 401, { error: 'Authentication required' });
      return null;
    }
    const sess = db.getValidSession(hashToken(token));
    if (!sess) {
      sendJson(res, 401, { error: 'Invalid or expired admin session' });
      return null;
    }
    if (perm && !hasPermission(sess.role, perm)) {
      sendJson(res, 403, { error: `Forbidden: role "${sess.role}" lacks "${perm}"` });
      return null;
    }
    return sess;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const p = url.pathname;
      const method = req.method || 'GET';

      for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
      if (trustProxy) {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }

      // --- 1. Dashboard Web Console Static Assets ---
      if (method === 'GET' && (p === '/' || p === '/admin' || p === '/admin/')) {
        return sendFile(res, path.join(publicDir, 'index.html'), 'text/html; charset=utf-8');
      }
      if (method === 'GET' && p === '/admin/app.js') {
        return sendFile(res, path.join(publicDir, 'app.js'), 'application/javascript; charset=utf-8');
      }
      if (method === 'GET' && p === '/admin/styles.css') {
        return sendFile(res, path.join(publicDir, 'styles.css'), 'text/css; charset=utf-8');
      }

      // --- 2. Health & Public Thin-Client App Sync Endpoints (ZERO Secrets!) ---
      if (method === 'GET' && (p === '/health' || p === '/healthz' || p === '/api/health')) {
        const meta = db.getSyncVersion();
        return sendJson(res, 200, { ok: true, service: 'naamjaap-master-backend', syncVersion: meta });
      }

      if (method === 'GET' && p === '/api/app/bootstrap') {
        const clientId = url.searchParams.get('clientId') || '';
        const appVersion = url.searchParams.get('appVersion') || '';
        const language = url.searchParams.get('language') || 'Hinglish';
        const sinceVersion = Number(url.searchParams.get('sinceVersion') || 0);
        if (clientId) db.recordClientSync(clientId, appVersion, language);
        const payload = db.getAppBootstrapPayload({ language, sinceVersion });
        return sendJson(res, 200, payload);
      }

      if (method === 'POST' && p === '/api/app/books/shloks') {
        const body = await readJsonBody(req);
        const list = await generateBookShloksWithBackend(db, {
          bookTitle: String(body.bookTitle || 'Sacred Granth'),
          subtitle: String(body.subtitle || ''),
          author: String(body.author || ''),
          unitWord: String(body.unitWord || 'श्लोक'),
          startNumber: Number(body.startNumber || 1),
          count: Math.min(6, Math.max(1, Number(body.count || 4))),
          fetchImpl
        });
        return sendJson(res, 200, { shloks: list });
      }

      // --- 3. Admin Auth Routes ---
      if (method === 'POST' && p === '/api/admin/login') {
        const ip = getClientIp(req, trustProxy);
        if (limiter.isBlocked(ip)) {
          return sendJson(res, 429, { error: 'Too many failed login attempts. Try again later.' });
        }
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim().toLowerCase();
        if (userLimiter.isBlocked(username || 'anonymous')) {
          return sendJson(res, 429, { error: 'Too many failed login attempts for this account. Try again later.' });
        }
        const admin = db.getAdminByUsername(body.username);
        if (!admin || !admin.active || !verifyPassword(body.password || '', admin.password_hash)) {
          limiter.recordFailure(ip);
          userLimiter.recordFailure(username || 'anonymous');
          db.logAudit(body.username || 'unknown', 'anonymous', 'LOGIN_FAILED', ip);
          return sendJson(res, 401, { error: 'Invalid username or password' });
        }
        limiter.reset(ip);
        userLimiter.reset(username);
        const rawToken = createSessionToken();
        db.saveSession(hashToken(rawToken), admin.id, admin.role, ip);
        db.logAudit(admin.username, admin.role, 'LOGIN_SUCCESS', ip);
        return sendJson(
          res,
          200,
          {
            token: rawToken,
            admin: { id: admin.id, username: admin.username, role: admin.role }
          },
          {
            'Set-Cookie': adminSessionCookie(rawToken, 7 * 86400)
          }
        );
      }

      if (method === 'POST' && p === '/api/admin/logout') {
        const token = extractAdminSessionToken(req);
        if (token) db.deleteSession(hashToken(token));
        return sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': adminSessionCookie('', 0) }
        );
      }

      if (method === 'GET' && p === '/api/admin/me') {
        const sess = requireAdmin(req, res, 'overview:read');
        if (!sess) return;
        return sendJson(res, 200, {
          admin: { id: sess.admin_id, username: sess.username, role: sess.role }
        });
      }

      // --- 4. Admin Dashboard Overview ---
      if (method === 'GET' && p === '/api/admin/overview') {
        const sess = requireAdmin(req, res, 'overview:read');
        if (!sess) return;
        return sendJson(res, 200, db.getOverviewMetrics());
      }

      // --- 5. AI Management ---
      if (method === 'GET' && p === '/api/admin/ai/state') {
        const sess = requireAdmin(req, res, 'ai:read');
        if (!sess) return;
        const logs = db.db.prepare('SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT 40').all();
        return sendJson(res, 200, {
          settings: db.getAiSettings(),
          providers: db.listProvidersPublic(),
          usageLogs: logs
        });
      }

      if (method === 'PUT' && p === '/api/admin/ai/settings') {
        const sess = requireAdmin(req, res, 'ai:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        const updated = db.updateAiSettings(body);
        db.logAudit(sess.username, sess.role, 'UPDATE_AI_SETTINGS', 'ai_settings', JSON.stringify(body));
        return sendJson(res, 200, { settings: updated });
      }

      if (method === 'PUT' && p.startsWith('/api/admin/ai/providers/') && !p.endsWith('/test')) {
        const sess = requireAdmin(req, res, 'ai:write');
        if (!sess) return;
        const id = p.split('/').pop();
        const body = await readJsonBody(req);
        if ((body.api_key !== undefined || body.clear_key) && !hasPermission(sess.role, 'ai:keys')) {
          return sendJson(res, 403, { error: 'Only super_admin can modify API keys' });
        }
        const updated = db.updateProvider(id, body, hasPermission(sess.role, 'ai:keys'));
        if (!updated) return sendJson(res, 404, { error: 'Provider not found' });
        const safeLog = { ...body, api_key: body.api_key ? '***ENCRYPTED***' : undefined };
        db.logAudit(sess.username, sess.role, 'UPDATE_AI_PROVIDER', id, JSON.stringify(safeLog));
        return sendJson(res, 200, { provider: updated });
      }

      if (method === 'POST' && /^\/api\/admin\/ai\/providers\/[^/]+\/test$/.test(p)) {
        const sess = requireAdmin(req, res, 'ai:write');
        if (!sess) return;
        const id = p.split('/')[5];
        const result = await testSingleProvider(db, id, fetchImpl);
        db.logAudit(sess.username, sess.role, 'TEST_AI_PROVIDER', id, `${result.latencyMs}ms`);
        return sendJson(res, 200, result);
      }

      // --- 6. Manual Story JSON Management System (Zero AI Dependency) ---
      if (method === 'GET' && p === '/api/admin/stories') {
        const sess = requireAdmin(req, res, 'stories:read');
        if (!sess) return;
        const stories = db.listStoriesAdmin({
          dateKey: url.searchParams.get('date') || '',
          category: url.searchParams.get('category') || '',
          status: url.searchParams.get('status') || '',
          search: url.searchParams.get('q') || '',
          limit: url.searchParams.get('limit') || 400
        });
        return sendJson(res, 200, {
          stories,
          categories: db.listCategories(false),
          todayDate: todayDateKey()
        });
      }

      if (method === 'POST' && p === '/api/admin/stories/preview-json') {
        const sess = requireAdmin(req, res, 'stories:read');
        if (!sess) return;
        const body = await readJsonBody(req);
        const raw = body && typeof body === 'object' && 'json' in body ? body.json : body;
        const report = parseAndValidateStoryJson(raw, db);
        return sendJson(res, 200, report);
      }

      if (method === 'POST' && p === '/api/admin/stories/import-json') {
        const sess = requireAdmin(req, res, 'stories:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        const raw = body && typeof body === 'object' && 'json' in body ? body.json : body;
        const mode = body && body.mode === 'upsert' ? 'upsert' : 'merge';
        const report = parseAndValidateStoryJson(raw, db);
        if (!report.valid) {
          return sendJson(res, 400, {
            error: report.errors[0] || 'Invalid Story JSON',
            errors: report.errors,
            warnings: report.warnings
          });
        }
        const imported = db.importStoriesJsonBatch(report.stories, {
          updateExisting: mode === 'upsert',
          adminUsername: sess.username
        });
        db.logAudit(
          sess.username,
          sess.role,
          'IMPORT_STORIES_JSON',
          `mode=${mode}`,
          `inserted=${imported.inserted}, updated=${imported.updated}, skipped=${imported.skipped}, newCats=${imported.categoriesAdded.length}`
        );
        return sendJson(res, 200, {
          ok: true,
          mode,
          summary: report.summary,
          warnings: report.warnings,
          ...imported
        });
      }

      if (method === 'GET' && p === '/api/admin/stories/export-json') {
        const sess = requireAdmin(req, res, 'stories:read');
        if (!sess) return;
        const all = db.listStoriesAdmin({ limit: 5000 });
        const exported = all.map((s) => ({
          id: s.id,
          title: s.title,
          description: s.description || '',
          full_story: s.body,
          category: s.category,
          deity_name: s.deity_name || '',
          thumbnail: s.thumbnail || '',
          moral: s.moral || '',
          date_key: s.date_key,
          language: s.language || 'Hinglish',
          status: s.status || 'published'
        }));
        return sendJson(
          res,
          200,
          {
            exportedAt: new Date().toISOString(),
            totalCount: exported.length,
            stories: exported
          },
          {
            'Content-Disposition': `attachment; filename="naamjaap-stories-${todayDateKey()}.json"`
          }
        );
      }

      if (method === 'POST' && p === '/api/admin/stories') {
        const sess = requireAdmin(req, res, 'stories:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        const fullStory = String(body.full_story || body.body || '').trim();
        if (!body.title || !fullStory || !body.category) {
          return sendJson(res, 400, { error: 'title, category and full_story are required' });
        }
        const dateKey = body.date_key || todayDateKey();
        const story = {
          id: buildStoryId(dateKey, body.category, body.title),
          date_key: dateKey,
          category: body.category,
          deity_name: body.deity_name || body.deity || '',
          description: body.description || '',
          body: fullStory,
          title: body.title,
          moral: body.moral || '',
          thumbnail: body.thumbnail || '',
          language: body.language || 'Hinglish',
          source_model: 'manual-json',
          status: body.status || 'published'
        };
        const inserted = db.insertStoriesDedup([story]);
        if (!inserted) return sendJson(res, 409, { error: 'Duplicate story title already exists' });
        db.logAudit(sess.username, sess.role, 'CREATE_STORY', story.id, story.title);
        return sendJson(res, 201, { story });
      }

      if (method === 'PUT' && p.startsWith('/api/admin/stories/')) {
        const sess = requireAdmin(req, res, 'stories:write');
        if (!sess) return;
        const id = decodeURIComponent(p.slice('/api/admin/stories/'.length));
        const body = await readJsonBody(req);
        const updated = db.updateStoryAdmin(id, body, sess.username);
        if (!updated) return sendJson(res, 404, { error: 'Story not found' });
        db.logAudit(sess.username, sess.role, 'UPDATE_STORY', id, `status=${updated.status}`);
        return sendJson(res, 200, { story: updated });
      }

      if (method === 'DELETE' && p.startsWith('/api/admin/stories/')) {
        const sess = requireAdmin(req, res, 'stories:write');
        if (!sess) return;
        const id = decodeURIComponent(p.slice('/api/admin/stories/'.length));
        const deleted = db.deleteStoryAdmin(id);
        if (!deleted) return sendJson(res, 404, { error: 'Story not found' });
        db.logAudit(sess.username, sess.role, 'DELETE_STORY', id);
        return sendJson(res, 200, { ok: true });
      }

      // --- 7. Categories, App Config, Books & Notifications ---
      if (method === 'GET' && p === '/api/admin/config') {
        const sess = requireAdmin(req, res, 'config:read');
        if (!sess) return;
        return sendJson(res, 200, {
          config: db.getAllAppConfig(),
          categories: db.listCategories(false),
          bookContents: db.listBookContents(false),
          notifications: db.listNotifications(false),
          syncVersion: db.getSyncVersion()
        });
      }

      if (method === 'PUT' && p.startsWith('/api/admin/config/')) {
        const sess = requireAdmin(req, res, 'config:write');
        if (!sess) return;
        const key = p.split('/').pop();
        if (!['maintenance_mode', 'features', 'home_content', 'announcement'].includes(key)) {
          return sendJson(res, 400, { error: 'Invalid config key' });
        }
        const body = await readJsonBody(req);
        if (key === 'announcement') {
          body.id = body.id || ('ann_' + Date.now());
          body.updated_at = Date.now();
        }
        const saved = db.setAppConfigKey(key, body);
        db.logAudit(sess.username, sess.role, 'UPDATE_APP_CONFIG', key, JSON.stringify(body));
        return sendJson(res, 200, { key, value: saved, syncVersion: db.getSyncVersion() });
      }

      if (method === 'POST' && p === '/api/admin/categories') {
        const sess = requireAdmin(req, res, 'config:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        const list = db.saveCategory(body);
        db.logAudit(sess.username, sess.role, 'SAVE_CATEGORY', body.name || String(body.id));
        return sendJson(res, 200, { categories: list });
      }

      if (method === 'DELETE' && p.startsWith('/api/admin/categories/')) {
        const sess = requireAdmin(req, res, 'config:write');
        if (!sess) return;
        const id = Number(p.split('/').pop());
        db.deleteCategory(id);
        db.logAudit(sess.username, sess.role, 'DELETE_CATEGORY', String(id));
        return sendJson(res, 200, { categories: db.listCategories(false) });
      }

      if (method === 'POST' && p === '/api/admin/books') {
        const sess = requireAdmin(req, res, 'books:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        const list = db.saveBookContent(body);
        db.logAudit(sess.username, sess.role, 'SAVE_BOOK_CONTENT', body.book_id, body.label);
        return sendJson(res, 200, { bookContents: list });
      }

      if (method === 'DELETE' && p.startsWith('/api/admin/books/')) {
        const sess = requireAdmin(req, res, 'books:write');
        if (!sess) return;
        const id = Number(p.split('/').pop());
        db.deleteBookContent(id);
        db.logAudit(sess.username, sess.role, 'DELETE_BOOK_CONTENT', String(id));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'POST' && p === '/api/admin/notifications') {
        const sess = requireAdmin(req, res, 'notifications:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        if (!body.title || !body.body) return sendJson(res, 400, { error: 'title and body required' });
        const item = db.createNotification(body);
        db.logAudit(sess.username, sess.role, 'PUBLISH_NOTIFICATION', item.title);
        return sendJson(res, 201, { notification: item });
      }

      if (method === 'PUT' && p.startsWith('/api/admin/notifications/')) {
        const sess = requireAdmin(req, res, 'notifications:write');
        if (!sess) return;
        const id = Number(p.split('/').pop());
        const body = await readJsonBody(req);
        db.toggleNotification(id, Boolean(body.active));
        db.logAudit(sess.username, sess.role, 'TOGGLE_NOTIFICATION', String(id));
        return sendJson(res, 200, { ok: true });
      }

      if (method === 'DELETE' && p.startsWith('/api/admin/notifications/')) {
        const sess = requireAdmin(req, res, 'notifications:write');
        if (!sess) return;
        const id = Number(p.split('/').pop());
        db.deleteNotification(id);
        db.logAudit(sess.username, sess.role, 'DELETE_NOTIFICATION', String(id));
        return sendJson(res, 200, { ok: true });
      }

      // --- 8. Admin Users & Audit Logs ---
      if (method === 'GET' && p === '/api/admin/users') {
        const sess = requireAdmin(req, res, 'admins:read');
        if (!sess) return;
        return sendJson(res, 200, { admins: db.listAdmins() });
      }

      if (method === 'POST' && p === '/api/admin/users') {
        const sess = requireAdmin(req, res, 'admins:write');
        if (!sess) return;
        const body = await readJsonBody(req);
        if (!body.username || !body.password || body.password.length < 6) {
          return sendJson(res, 400, { error: 'username and password (min 6 chars) required' });
        }
        const role = ['super_admin', 'editor', 'viewer'].includes(body.role) ? body.role : 'editor';
        const created = db.createAdmin({ username: body.username, password: body.password, role });
        db.logAudit(sess.username, sess.role, 'CREATE_ADMIN', created.username, `role=${role}`);
        return sendJson(res, 201, { admin: { id: created.id, username: created.username, role: created.role } });
      }

      if (method === 'PUT' && p.startsWith('/api/admin/users/')) {
        const sess = requireAdmin(req, res, 'admins:write');
        if (!sess) return;
        const id = Number(p.split('/').pop());
        const body = await readJsonBody(req);
        const updated = db.updateAdmin(id, body);
        db.logAudit(sess.username, sess.role, 'UPDATE_ADMIN', String(id));
        return sendJson(res, 200, { admin: updated });
      }

      if (method === 'GET' && p === '/api/admin/audit') {
        const sess = requireAdmin(req, res, 'audit:read');
        if (!sess) return;
        const logs = db.db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 120').all();
        return sendJson(res, 200, { logs });
      }

      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || 'Server error' });
    }
  });

  server.on('close', () => {
    try { db.db.close(); } catch {}
  });

  return { server, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  loadDotEnv(path.resolve(__dirname, '..', '.env'));

  const isProduction = process.env.NODE_ENV === 'production' || process.env.RENDER === 'true';
  if (isProduction) {
    const pw = String(process.env.ADMIN_PASSWORD || '').trim();
    const weak = !pw || pw.length < 12
      || pw === 'ChangeMeNow#2026' || pw === 'NaamJaap@2026' || pw === 'admin';
    if (weak) {
      console.error(
        '[SECURITY] Refusing to start in production: set a strong ADMIN_PASSWORD (12+ chars).'
      );
      process.exit(1);
    }
    if (!process.env.MASTER_ENCRYPTION_KEY) {
      console.warn('[SECURITY] MASTER_ENCRYPTION_KEY is unset; using DATA_DIR/.master.key (keep the disk persistent).');
    }
  }

  const port = Number(process.env.PORT || 8787);
  const host = process.env.HOST || '0.0.0.0';
  const { server } = createMasterServer({ env: process.env });
  server.headersTimeout = 20_000;
  server.requestTimeout = 30_000;
  server.keepAliveTimeout = 5_000;
  server.listen(port, host, () => {
    const origin = process.env.PUBLIC_ORIGIN && !process.env.PUBLIC_ORIGIN.includes('*')
      ? process.env.PUBLIC_ORIGIN
      : `http://${host}:${port}`;
    console.log(`NaamJaap Master Backend & Admin Dashboard: ${origin}/admin`);
  });

  const shutdown = (signal) => {
    console.log(`[${signal}] shutting down cleanly...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => {
    console.error('[unhandledRejection]', err && err.message ? err.message : err);
  });
}
