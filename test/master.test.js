import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMasterServer } from '../src/server.js';

function startTestServer(env, fetchImpl) {
  const { server, db } = createMasterServer({ env, fetchImpl });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        db,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

test('enforces auth, RBAC, and AES-256-GCM key isolation', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-master-sec-'));
  const srv = await startTestServer({
    ADMIN_USERNAME: 'rootadmin',
    ADMIN_PASSWORD: 'StrongPassword#1',
    GEMINI_API_KEY: 'AIzaTestSecretKey123456',
    MASTER_ENCRYPTION_KEY: 'master-test-encryption-secret',
    DATA_DIR: tmp
  });

  try {
    const boot = await fetch(`${srv.baseUrl}/api/app/bootstrap?clientId=c1&appVersion=6.2`).then((r) => r.json());
    assert.equal(boot.categories.length, 10);
    assert.equal(JSON.stringify(boot).includes('AIzaTestSecretKey'), false);

    const unauth = await fetch(`${srv.baseUrl}/api/admin/overview`);
    assert.equal(unauth.status, 401);

    const rawRow = srv.db.db.prepare("SELECT encrypted_api_key, key_hint FROM ai_providers WHERE id = 'gemini'").get();
    assert.ok(rawRow.encrypted_api_key.includes(':'));
    assert.equal(rawRow.encrypted_api_key.includes('AIzaTestSecretKey'), false);

    const loginRes = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'rootadmin', password: 'StrongPassword#1' })
    }).then((r) => r.json());
    const superTok = loginRes.token;
    assert.ok(superTok);

    const createEd = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${superTok}` },
      body: JSON.stringify({ username: 'editor1', password: 'EditorPass#1', role: 'editor' })
    });
    assert.equal(createEd.status, 201);

    const edLogin = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'editor1', password: 'EditorPass#1' })
    }).then((r) => r.json());
    const edTok = edLogin.token;

    const keyTry = await fetch(`${srv.baseUrl}/api/admin/ai/providers/gemini`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${edTok}` },
      body: JSON.stringify({ api_key: 'hacked-key' })
    });
    assert.equal(keyTry.status, 403);

    const userTry = await fetch(`${srv.baseUrl}/api/admin/users`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${edTok}` }
    });
    assert.equal(userTry.status, 403);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validates, previews, imports, merges, updates, exports JSON stories without AI dependency', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-master-json-'));
  const srv = await startTestServer({
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'Password123!',
    DATA_DIR: tmp
  });

  try {
    const { token } = await fetch(`${srv.baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Password123!' })
    }).then((r) => r.json());

    // 1. Reject invalid JSON cleanly
    const badPrev = await fetch(`${srv.baseUrl}/api/admin/stories/preview-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ json: '{not-valid-json' })
    }).then((r) => r.json());
    assert.equal(badPrev.valid, false);

    // 2. Build 40-story ChatGPT JSON pack (across deities + new custom category)
    const deities = ['Shri Krishna', 'Radha Rani', 'Bhagwan Shiv', 'Shri Ram', 'Hanuman Ji'];
    const stories40 = Array.from({ length: 40 }, (_, i) => ({
      title: `Divya Leela Story ${i + 1}`,
      deity_name: deities[i % deities.length],
      category: i === 39 ? 'Vrindavan Ras Leela' : 'Shri Krishna Leela',
      description: `Short intro for story ${i + 1} celebrating ${deities[i % deities.length]}.`,
      full_story: `Pavitra katha number ${i + 1}: In sacred Vrindavan, ${deities[i % deities.length]} blessed a humble devotee who chanted continuously with pure love and patience.`,
      moral: 'Steadfast Naam Jaap brings joy and inner peace.',
      thumbnail: `https://example.com/thumb_${i + 1}.jpg`
    }));

    const prev = await fetch(`${srv.baseUrl}/api/admin/stories/preview-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ json: JSON.stringify({ stories: stories40 }) })
    }).then((r) => r.json());
    assert.equal(prev.valid, true);
    assert.equal(prev.summary.newCount, 40);
    assert.ok(prev.newCategories.includes('Vrindavan Ras Leela'));

    const imp1 = await fetch(`${srv.baseUrl}/api/admin/stories/import-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ json: { stories: stories40 }, mode: 'merge' })
    }).then((r) => r.json());
    assert.equal(imp1.inserted, 40);
    assert.equal(imp1.skipped, 0);

    // 3. Re-importing same stories in merge mode skips duplicates & preserves existing
    const impDup = await fetch(`${srv.baseUrl}/api/admin/stories/import-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({
        json: [
          stories40[0],
          {
            title: 'Brand New Story 41',
            deity_name: 'Hanuman Ji',
            category: 'Bhakti Stories',
            description: 'Sankat Mochan Hanuman Ji ki kripa.',
            full_story: 'Hanuman Ji always protects sincere devotees who remember Shri Ram in every challenge of life.',
            moral: 'Courage comes from true devotion.'
          }
        ],
        mode: 'merge'
      })
    }).then((r) => r.json());
    assert.equal(impDup.inserted, 1);
    assert.equal(impDup.skipped, 1);

    // 4. Upsert updates existing story cleanly without deleting others
    const updatedFirst = { ...stories40[0], description: 'Updated Description V2' };
    const impUpsert = await fetch(`${srv.baseUrl}/api/admin/stories/import-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({ json: [updatedFirst], mode: 'upsert' })
    }).then((r) => r.json());
    assert.equal(impUpsert.updated, 1);

    // 5. Export JSON returns all 41 stories cleanly
    const exp = await fetch(`${srv.baseUrl}/api/admin/stories/export-json`, {
      headers: { 'Authorization': `Bearer ${token}` }
    }).then((r) => r.json());
    assert.equal(exp.totalCount, 41);
    assert.equal(exp.stories.find((s) => s.title === stories40[0].title).description, 'Updated Description V2');

    // 6. Individual delete + app bootstrap sync
    const toDelete = exp.stories[5];
    await fetch(`${srv.baseUrl}/api/admin/stories/${encodeURIComponent(toDelete.id)}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const boot = await fetch(`${srv.baseUrl}/api/app/bootstrap?clientId=android-1&appVersion=6.2`).then((r) => r.json());
    assert.equal(boot.stories.length, 40);
    assert.ok(boot.deletedStoryIds.includes(toDelete.id));
    assert.ok(boot.categories.includes('Vrindavan Ras Leela'));
    assert.ok(boot.stories[0].deity_name);
    assert.ok(boot.stories[0].description);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
