import { normalizeText } from './models.js';

const STOP_WORDS = new Set([
  'about',
  'after',
  'all',
  'also',
  'and',
  'any',
  'are',
  'for',
  'from',
  'into',
  'just',
  'only',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'this',
  'those',
  'with',
]);

const DOMAIN_SIGNALS = [
  {
    pattern: /\b(pricing|deal|lead|prospect|opportunity|sales)\b/,
    haystack: /\b(pricing|quote|deal|discount|lead|prospect|demo|opportunity|budget)\b/,
  },
  {
    pattern: /\b(investor|fundraising|fundraise)\b/,
    haystack: /\b(investor|fund|term sheet|pitch|raise|seed|series a)\b/,
  },
  {
    pattern: /\b(urgent|asap|critical|important)\b/,
    haystack: /\b(urgent|asap|immediately|critical|priority|important)\b/,
  },
  {
    pattern: /\b(negative feedback|complaint|unhappy|angry)\b/,
    haystack: /\b(complaint|bad|broken|terrible|angry|refund|unhappy|disappointed)\b/,
  },
  {
    pattern: /\b(payment|invoice|billing|charge|stripe)\b/,
    haystack: /\b(payment|invoice|billing|charge|refund|card|subscription)\b/,
  },
];

function flatten(value, parts = []) {
  if (value == null) return parts;
  if (Array.isArray(value)) {
    value.forEach((item) => flatten(item, parts));
    return parts;
  }
  if (typeof value === 'object') {
    Object.keys(value).forEach((key) => flatten(value[key], parts));
    return parts;
  }
  const text = normalizeText(value);
  if (text) parts.push(text.toLowerCase());
  return parts;
}

export function matchesAIFilter(event, aiFilter) {
  const prompt = normalizeText(aiFilter).toLowerCase();
  if (!prompt) return true;

  const haystack = flatten(event).join('\n');
  if (!haystack) return false;

  for (let i = 0; i < DOMAIN_SIGNALS.length; i += 1) {
    const signal = DOMAIN_SIGNALS[i];
    if (signal.pattern.test(prompt) && !signal.haystack.test(haystack)) {
      return false;
    }
  }

  const keywords = prompt
    .split(/[^a-z0-9]+/i)
    .map((item) => item.trim())
    .filter((item) => item.length >= 4 && !STOP_WORDS.has(item));

  if (!keywords.length) return true;

  const matched = keywords.filter((item) => haystack.includes(item)).length;
  return matched >= Math.max(1, Math.ceil(keywords.length / 2));
}
