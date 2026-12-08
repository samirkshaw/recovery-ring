// Scam-script similarity: cosine similarity over word and word-pair counts after light cleaning.
// Works on English text. The Extractor sub-agent translates other languages to English first.
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'is', 'are', 'was', 'be', 'it', 'this', 'that', 'for', 'on', 'in', 'at', 'by', 'as', 'with', 'from', 'your', 'you', 'we', 'our', 'us', 'me', 'my', 'i', 'will', 'can', 'please', 'dear', 'now', 'right', 'so', 'if', 'then', 'has', 'have', 'had', 'been', 'being', 'not', 'no', 'do', 'does', 'did', 'out', 'up', 'get', 'getting', 'send', 'sent']);

function stem(w) {
  return w.replace(/(ing|ed|es|s|e)$/i, '');
}

export function tokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem)
    .filter((w) => w.length > 1);
}

function vector(text) {
  const t = tokens(text);
  const v = new Map();
  const add = (k) => v.set(k, (v.get(k) || 0) + 1);
  t.forEach((w) => add(w));
  for (let i = 0; i < t.length - 1; i++) add(`${t[i]} ${t[i + 1]}`);
  return v;
}

export function similarity(a, b) {
  const va = vector(a);
  const vb = vector(b);
  let dot = 0;
  for (const [k, x] of va) if (vb.has(k)) dot += x * vb.get(k);
  const na = Math.sqrt([...va.values()].reduce((s, x) => s + x * x, 0));
  const nb = Math.sqrt([...vb.values()].reduce((s, x) => s + x * x, 0));
  return na && nb ? dot / (na * nb) : 0;
}

export const SCRIPT_LINK_THRESHOLD = 0.25;
