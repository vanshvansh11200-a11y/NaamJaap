import { buildStoryId, normalizeTitle, todayDateKey } from './db.js';

export function buildCategoryPrompt({ category, count, language, dateKey, styleGuide, excludeTitles = [] }) {
  const recentAvoid = excludeTitles.slice(-80);
  const avoidClause = recentAvoid.length
    ? `\nStrictly avoid repeating or paraphrasing these titles:\n- ${recentAvoid.join('\n- ')}`
    : '';

  const langRule =
    language === 'Hindi'
      ? 'Write soulful, natural Devanagari Hindi.'
      : language === 'English'
        ? 'Write clear, warm, inspiring English.'
        : 'Write natural Hinglish (Hindi words written cleanly in Roman script).';

  const catRule =
    category === 'Premanand Maharaj Ji Stories'
      ? 'Center on Vrindavan Rasik Sant Shri Hit Premanand Govind Sharan Maharaj Ji teachings, Radha Naam mahima, Ekantik prem, humility, and steady daily sadhana.'
      : `Stay authentic to the category "${category}".`;

  return [
    `Date: ${dateKey}.`,
    `Style direction: ${styleGuide || 'Warm, devotional, uplifting, original.'}`,
    `Generate exactly ${count} completely distinct devotional stories for category "${category}".`,
    langRule,
    catRule,
    'Each story must be 100-155 words with a distinct plot, vivid setting, and 1-sentence moral.',
    avoidClause,
    'Return ONLY valid JSON: {"stories":[{"title":"string","body":"string","moral":"string"}]}.'
  ].join('\n');
}

export function parseStoriesJson(rawText, { category, dateKey, language, sourceModel, excludeNormSet }) {
  const text = String(rawText || '').trim();
  const objStart = text.indexOf('{');
  const arrStart = text.indexOf('[');
  let slice = text;
  if (objStart >= 0 && (arrStart < 0 || objStart < arrStart)) {
    const end = text.lastIndexOf('}');
    if (end > objStart) slice = text.slice(objStart, end + 1);
  } else if (arrStart >= 0) {
    const end = text.lastIndexOf(']');
    if (end > arrStart) slice = text.slice(arrStart, end + 1);
  }

  const parsed = JSON.parse(slice);
  const rows = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.stories) ? parsed.stories : []);
  const accepted = [];
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue;
    const title = String(r.title || '').trim();
    const body = String(r.body || '').trim();
    const moral = String(r.moral || '').trim();
    if (!title || body.length < 35) continue;
    const norm = normalizeTitle(title);
    if (!norm || excludeNormSet.has(norm)) continue;
    excludeNormSet.add(norm);
    accepted.push({
      id: buildStoryId(dateKey, category, title),
      date_key: dateKey,
      category,
      title,
      body,
      moral: moral || 'Sacha prem aur nirantar Naam Smaran jeevan ko divya banata hai.',
      language,
      source_model: sourceModel
    });
  }
  return accepted;
}

export async function callProviderPrompt(provider, prompt, fetchImpl = globalThis.fetch) {
  if (!provider?.apiKey) {
    throw new Error(`Provider ${provider?.id || 'unknown'} has no configured API key`);
  }
  const model = provider.model;
  const temperature = Number(provider.temperature ?? 0.85);
  const maxTokens = Number(provider.max_tokens ?? 2200);

  if (provider.id === 'gemini') {
    const candidates = [model, 'gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite']
      .filter((m, idx, arr) => m && arr.indexOf(m) === idx);
    let lastErr = null;
    for (const candidateModel of candidates) {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`;
      try {
        const resp = await fetchImpl(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': provider.apiKey
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature,
              maxOutputTokens: maxTokens,
              responseMimeType: 'application/json'
            }
          }),
          signal: AbortSignal.timeout(40_000)
        });
        if (!resp.ok) {
          const err = await resp.text().catch(() => '');
          lastErr = new Error(`Gemini (${candidateModel}) HTTP ${resp.status}: ${err.slice(0, 180)}`);
          if ([404, 429, 500, 502, 503, 504].includes(resp.status)) continue;
          throw lastErr;
        }
        const data = await resp.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
          lastErr = new Error(`Gemini (${candidateModel}) returned empty response`);
          continue;
        }
        return text;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr || new Error('All Gemini models failed');
  }

  let endpoint = 'https://api.openai.com/v1/chat/completions';
  const extraHeaders = {};
  if (provider.id === 'groq') endpoint = 'https://api.groq.com/openai/v1/chat/completions';
  else if (provider.id === 'openrouter') {
    endpoint = 'https://openrouter.ai/api/v1/chat/completions';
    extraHeaders['HTTP-Referer'] = 'https://naamjaap.local';
    extraHeaders['X-Title'] = 'NaamJaap Master Backend';
  } else if (provider.id === 'huggingface') {
    endpoint = 'https://router.huggingface.co/v1/chat/completions';
  }

  const resp = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${provider.apiKey}`,
      ...extraHeaders
    },
    body: JSON.stringify({
      model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: 'You are a reverent Indian devotional storyteller returning strict JSON only.' },
        { role: 'user', content: prompt }
      ]
    }),
    signal: AbortSignal.timeout(45_000)
  });

  if (!resp.ok) {
    const err = await resp.text().catch(() => '');
    throw new Error(`${provider.id} HTTP ${resp.status}: ${err.slice(0, 180)}`);
  }
  const data = await resp.json();
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error(`${provider.id} returned empty choices`);
  return text;
}

export async function testSingleProvider(db, providerId, fetchImpl = globalThis.fetch) {
  const provider = db.getDecryptedProviderById(providerId);
  if (!provider) throw new Error('Unknown provider');
  if (!provider.apiKey) throw new Error('No API key configured for ' + provider.display_name);

  const start = Date.now();
  try {
    const raw = await callProviderPrompt(
      provider,
      'Return strict JSON: {"ok":true,"greeting":"Radhe Radhe"}',
      fetchImpl
    );
    const latency = Date.now() - start;
    db.recordAiUsage({
      providerId: provider.id,
      model: provider.model,
      purpose: 'test_prompt',
      status: 'SUCCESS',
      tokensEst: Math.ceil(raw.length / 4),
      latencyMs: latency
    });
    return { ok: true, latencyMs: latency, sample: raw.slice(0, 160) };
  } catch (err) {
    const latency = Date.now() - start;
    db.recordAiUsage({
      providerId: provider.id,
      model: provider.model,
      purpose: 'test_prompt',
      status: 'ERROR',
      latencyMs: latency,
      errorMsg: err.message
    });
    throw err;
  }
}

export async function generateDailyStoriesBatch(
  db,
  {
    dateKey = todayDateKey(),
    onlyCategory = '',
    languageOverride = '',
    fetchImpl = globalThis.fetch
  } = {}
) {
  const aiSet = db.getAiSettings();
  if (!aiSet.ai_enabled) {
    throw new Error('AI generation is currently disabled in Master AI Settings');
  }

  const providers = db.getDecryptedEnabledProviders();
  if (!providers.length) {
    throw new Error('No enabled AI providers with a valid API key & remaining daily quota');
  }

  const categories = db.listCategories(true).filter((c) => !onlyCategory || c.name === onlyCategory);
  if (!categories.length) {
    throw new Error('No active story categories found');
  }

  const language = languageOverride || aiSet.default_language || 'Hinglish';
  const statusOnSave = aiSet.auto_publish_stories ? 'published' : 'pending';
  const existingCounts = db.getDateCategoryCounts(dateKey);
  const avoidTitles = db.getAllKnownTitles(600);
  const excludeNormSet = new Set(avoidTitles.map(normalizeTitle).filter(Boolean));

  let totalInserted = 0;
  const warnings = [];
  const usedModels = new Set();

  for (const cat of categories) {
    const quota = Math.max(1, Number(cat.stories_quota || aiSet.stories_per_category || 4));
    const currentInCat = existingCounts[cat.name] || 0;
    let remaining = Math.max(0, quota - currentInCat);
    if (remaining === 0) continue;

    const collectedForCat = [];
    for (const prov of providers) {
      if (remaining <= 0) break;
      const start = Date.now();
      const prompt = buildCategoryPrompt({
        category: cat.name,
        count: remaining,
        language,
        dateKey,
        styleGuide: aiSet.system_prompt_style,
        excludeTitles: [...avoidTitles, ...collectedForCat.map((s) => s.title)]
      });
      try {
        const raw = await callProviderPrompt(prov, prompt, fetchImpl);
        const parsed = parseStoriesJson(raw, {
          category: cat.name,
          dateKey,
          language,
          sourceModel: `${prov.id}:${prov.model}`,
          excludeNormSet
        });
        const accepted = parsed.slice(0, remaining).map((s) => ({ ...s, status: statusOnSave }));
        const inserted = db.insertStoriesDedup(accepted);
        totalInserted += inserted;
        collectedForCat.push(...accepted);
        avoidTitles.push(...accepted.map((a) => a.title));
        remaining = Math.max(0, quota - (currentInCat + collectedForCat.length));
        usedModels.add(`${prov.id}:${prov.model}`);
        db.recordAiUsage({
          providerId: prov.id,
          model: prov.model,
          purpose: onlyCategory ? 'manual_generate' : 'daily_stories',
          status: 'SUCCESS',
          storiesGenerated: inserted,
          tokensEst: Math.ceil((prompt.length + raw.length) / 4),
          latencyMs: Date.now() - start
        });
      } catch (err) {
        db.recordAiUsage({
          providerId: prov.id,
          model: prov.model,
          purpose: onlyCategory ? 'manual_generate' : 'daily_stories',
          status: 'ERROR',
          latencyMs: Date.now() - start,
          errorMsg: err.message
        });
        warnings.push(`${cat.name} (${prov.id}): ${err.message}`);
      }
    }
  }

  if (totalInserted > 0 && !onlyCategory) {
    db.markSchedulerRun();
  }

  return {
    dateKey,
    language,
    inserted: totalInserted,
    modelsUsed: [...usedModels],
    warnings
  };
}

export async function generateBookShloksWithBackend(db, { bookTitle, subtitle, author, unitWord, startNumber, count = 4, fetchImpl = globalThis.fetch }) {
  const aiSet = db.getAiSettings();
  if (!aiSet.ai_enabled) {
    throw new Error('AI disabled');
  }
  const providers = db.getDecryptedEnabledProviders();
  if (!providers.length) {
    throw new Error('No AI providers configured');
  }

  const prompt = `Provide ${count} authentic Devanagari verses (${unitWord} ${startNumber} to ${startNumber + count - 1}) from "${bookTitle}" (${subtitle}, ${author}). Return ONLY JSON: {"shloks":[{"label":"${unitWord} N","verse":"...","meaning":"हिंदी भावार्थ: ..."}]}.`;
  for (const prov of providers) {
    const start = Date.now();
    try {
      const raw = await callProviderPrompt(prov, prompt, fetchImpl);
      const s = raw.indexOf('{');
      const e = raw.lastIndexOf('}');
      const obj = JSON.parse(s >= 0 && e > s ? raw.slice(s, e + 1) : raw);
      const list = Array.isArray(obj) ? obj : (obj.shloks || []);
      db.recordAiUsage({
        providerId: prov.id,
        model: prov.model,
        purpose: 'book_shloks',
        status: 'SUCCESS',
        tokensEst: Math.ceil((prompt.length + raw.length) / 4),
        latencyMs: Date.now() - start
      });
      return list;
    } catch (err) {
      db.recordAiUsage({
        providerId: prov.id,
        model: prov.model,
        purpose: 'book_shloks',
        status: 'ERROR',
        latencyMs: Date.now() - start,
        errorMsg: err.message
      });
    }
  }
  throw new Error('All configured AI providers failed');
}
