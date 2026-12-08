import { buildStoryId, normalizeTitle, todayDateKey } from './db.js';

function inferCategoryFromDeity(deity) {
  const d = String(deity || '').toLowerCase();
  if (d.includes('premanand')) return 'Premanand Maharaj Ji Stories';
  if (d.includes('radha') || d.includes('kishori')) return 'Radha Rani Stories';
  if (d.includes('krishna') || d.includes('kanha') || d.includes('govind') || d.includes('madhav')) return 'Shri Krishna Leela';
  if (d.includes('ram') || d.includes('sita') || d.includes('hanuman')) return 'Ramayan Stories';
  if (d.includes('mahabharat') || d.includes('arjun') || d.includes('bhishma')) return 'Mahabharat Stories';
  if (d.includes('sant') || d.includes('kabir') || d.includes('mira') || d.includes('tulsi') || d.includes('nanak')) return 'Sant Mahapurush Stories';
  return 'Bhakti Stories';
}

function makeShortDescription(fullStory) {
  const clean = String(fullStory || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= 140) return clean;
  return clean.slice(0, 137).replace(/\s+\S*$/, '') + '...';
}

function detectLanguage(title, fullStory) {
  const sample = `${title} ${fullStory}`;
  return /[\u0900-\u097F]/.test(sample) ? 'Hindi' : 'Hinglish';
}

/**
 * Parses and validates raw JSON text (or already-parsed object/array) from ChatGPT or manual upload.
 * Supports arbitrary batch sizes (40, 100, 200+ stories) with detailed per-item validation.
 */
export function parseAndValidateStoryJson(rawInput, db) {
  const errors = [];
  const warnings = [];

  let parsed;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return { valid: false, errors: ['JSON input is empty.'], warnings, stories: [], newCategories: [], summary: null };
    }
    try {
      // Strip accidental markdown ```json fences if pasted straight from ChatGPT
      const unfenced = trimmed
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
      parsed = JSON.parse(unfenced);
    } catch (e) {
      return {
        valid: false,
        errors: [`Invalid JSON syntax: ${e.message}`],
        warnings,
        stories: [],
        newCategories: [],
        summary: null
      };
    }
  } else {
    parsed = rawInput;
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.stories) ? parsed.stories : null);

  if (!rawList) {
    return {
      valid: false,
      errors: ['JSON must be an array of story objects ([...]) or an object containing a "stories" array ({"stories":[...]}).'],
      warnings,
      stories: [],
      newCategories: [],
      summary: null
    };
  }

  if (rawList.length === 0) {
    return {
      valid: false,
      errors: ['The stories array is empty (0 items found).'],
      warnings,
      stories: [],
      newCategories: [],
      summary: null
    };
  }

  const existingTitlesNorm = new Set(db.getAllKnownTitles(5000).map(normalizeTitle).filter(Boolean));
  const existingCategorySet = new Set(db.listCategories(false).map((c) => c.name));
  const seenInUpload = new Set();
  const discoveredNewCats = new Set();

  const normalizedStories = [];
  let duplicateCount = 0;
  let newCount = 0;
  let invalidCount = 0;

  rawList.forEach((item, idx) => {
    const rowNum = idx + 1;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      invalidCount++;
      errors.push(`Item #${rowNum}: expected a JSON object.`);
      return;
    }

    const title = String(item.title || '').trim();
    const fullStory = String(item.full_story || item.body || item.content || item.story || '').trim();
    const deityName = String(item.deity_name || item.deity || item.bhagwan || item.god || 'Sanatan Dharma').trim();
    const category = String(item.category || '').trim() || inferCategoryFromDeity(deityName);
    const description = String(item.description || item.summary || item.short_description || '').trim()
      || makeShortDescription(fullStory);
    const moral = String(item.moral || item.sikh || item.lesson || '').trim();
    const thumbnail = String(item.thumbnail || item.thumbnail_url || item.image || item.image_url || '').trim();
    const rawDate = String(item.date_key || item.date || '').trim();
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayDateKey();
    const language = String(item.language || '').trim() || detectLanguage(title, fullStory);
    const status = ['published', 'pending', 'rejected'].includes(item.status) ? item.status : 'published';

    if (!title) {
      invalidCount++;
      errors.push(`Item #${rowNum}: missing required "title".`);
      return;
    }
    if (fullStory.length < 20) {
      invalidCount++;
      errors.push(`Item #${rowNum} ("${title}"): "full_story" / "body" must be at least 20 characters.`);
      return;
    }

    const norm = normalizeTitle(title);
    if (seenInUpload.has(norm)) {
      duplicateCount++;
      warnings.push(`Item #${rowNum} ("${title}"): duplicate within uploaded JSON skipped.`);
      return;
    }
    seenInUpload.add(norm);

    const isExisting = existingTitlesNorm.has(norm);
    if (isExisting) {
      duplicateCount++;
    } else {
      newCount++;
    }

    if (!existingCategorySet.has(category)) {
      discoveredNewCats.add(category);
    }

    const explicitId = item.id ? String(item.id).trim() : '';
    normalizedStories.push({
      id: explicitId || buildStoryId(dateKey, category, title),
      date_key: dateKey,
      title,
      title_norm: norm,
      category,
      deity_name: deityName,
      description,
      body: fullStory,
      full_story: fullStory,
      moral,
      thumbnail,
      language,
      source_model: 'manual-json',
      status,
      is_existing: isExisting
    });
  });

  if (normalizedStories.length === 0) {
    return {
      valid: false,
      errors: errors.length ? errors : ['No valid stories found in JSON.'],
      warnings,
      stories: [],
      newCategories: [],
      summary: {
        totalInput: rawList.length,
        validCount: 0,
        invalidCount,
        newCount: 0,
        duplicateCount
      }
    };
  }

  return {
    valid: true,
    errors,
    warnings,
    stories: normalizedStories,
    newCategories: [...discoveredNewCats],
    summary: {
      totalInput: rawList.length,
      validCount: normalizedStories.length,
      invalidCount,
      newCount,
      duplicateCount
    }
  };
}
