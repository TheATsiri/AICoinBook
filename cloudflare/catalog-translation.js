import { CoinbookCatalogEnglish } from '../catalog-en.js';

const model = '@cf/meta/m2m100-1.2b';
const greek = /\p{Script=Greek}/u;
const cache = new Map();
const cacheLifetime = 10 * 60 * 1000;
const maxCacheEntries = 512;
const workersPerRequest = 6;

const coinFields = {
  collection_name: 'collection',
  name: 'name',
  country: 'country',
  denomination: 'denomination',
  description: 'description',
};
const collectionFields = { collection_name: 'collection', featured_coin: 'name' };

export function isEnglishCatalogRequest(request, path) {
  return request.method === 'GET' && request.headers.get('X-Coinbook-Language') === 'en' &&
    (['/api/coins', '/api/collections', '/api/explore'].includes(path) ||
      /^\/api\/users\/\d+\/(?:coins|collections)$/.test(path));
}

async function translate(ai, text) {
  const cached = cache.get(text);
  if (cached?.expires > Date.now()) return cached.english;

  const parts = text.split(/(https?:\/\/[^\s]+)/u);
  for (let index = 0; index < parts.length; index += 2) {
    const part = parts[index];
    if (!greek.test(part)) continue;
    const translated = await ai.run(model, { text: part.trim(), source_lang: 'el', target_lang: 'en' });
    const english = translated?.translated_text?.trim();
    if (!english || english === part.trim()) return null;
    parts[index] = part.replace(part.trim(), () => english);
  }
  const english = parts.join('');
  if (cache.size >= maxCacheEntries) cache.delete(cache.keys().next().value);
  cache.set(text, { english, expires: Date.now() + cacheLifetime });
  return english;
}

export async function translateCatalogResponse(response, ai) {
  const data = await response.clone().json().catch(() => null);
  const targets = new Set();
  for (const [rows, fields] of [[data?.coins, coinFields], [data?.collections, collectionFields]]) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      for (const [field, type] of Object.entries(fields)) {
        const value = row?.[field];
        if (typeof value !== 'string' || value.length > 600 || !greek.test(value)) continue;
        if (CoinbookCatalogEnglish[type](value) === value) targets.add(value);
      }
    }
  }
  if (!targets.size) return response;

  const pending = targets.values();
  const catalogEnglish = Object.create(null);
  let unavailable = false;
  await Promise.all(Array.from({ length: Math.min(targets.size, workersPerRequest) }, async () => {
    for (const original of pending) {
      if (unavailable) break;
      try {
        const english = await translate(ai, original);
        if (english) catalogEnglish[original] = english;
      } catch {
        // Avoid additional provider calls during an outage or when the free quota runs out.
        unavailable = true;
      }
    }
  }));
  if (unavailable) console.warn('Coinbook catalog translation unavailable');
  if (!Object.keys(catalogEnglish).length) return response;
  return Response.json({ ...data, catalogEnglish }, {
    headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
