const MAX_PERSON_DESCRIPTION_CHARS = 3000;
const MAX_PERSON_MATERIAL_ITEMS = 20;
const MAX_PERSON_MATERIAL_CHARS = 2000;
const MAX_PERSON_PROMPT_CHARS = 14000;

export const PERSON_PROFILE_SYSTEM_PROMPT = [
  'You create reusable system prompts for MetaCells AI formulas.',
  'Given a user description and supporting materials, write a compact assistant profile that can be used as a system prompt by another AI formula.',
  'Do not solve the downstream task. Do not copy long excerpts. Include only durable role, expertise, constraints, rules, terminology, and behavior that the materials support.',
  'Do not claim access to tools, permissions, memories, files, or live data that the receiving formula will not explicitly provide.',
  'Avoid secrets, credentials, private operational values, and unnecessary workbook internals.',
  'Return only the reusable profile text.',
].join(' ');

function normalizeText(value) {
  return String(value == null ? '' : value).trim();
}

function clampText(value, maxChars) {
  const text = String(value == null ? '' : value);
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, maxChars - 20)).trimEnd() + '\n[truncated]';
}

function formatMaterials(materials) {
  const items = (Array.isArray(materials) ? materials : [])
    .map((item, index) => {
      const source = item && typeof item === 'object' ? item : {};
      const value = normalizeText(source.value);
      if (!value) return null;
      const label =
        normalizeText(source.label || source.name || source.ref || source.source) ||
        `Material ${index + 1}`;
      const kind = normalizeText(source.itemKind || source.kind) || 'literal';
      return `${index + 1}. ${label} (${kind}): ${clampText(
        value,
        MAX_PERSON_MATERIAL_CHARS,
      )}`;
    })
    .filter(Boolean)
    .slice(0, MAX_PERSON_MATERIAL_ITEMS);

  if (!items.length) return '- none';
  return items.join('\n');
}

export function buildPersonProfilePrompt(input) {
  const source = input && typeof input === 'object' ? input : {};
  const description = clampText(
    normalizeText(source.description),
    MAX_PERSON_DESCRIPTION_CHARS,
  );
  const materials = formatMaterials(source.materials);
  return clampText(
    [
      'Create a reusable AI assistant profile/system prompt.',
      '',
      'User description/instructions:',
      description || '- none',
      '',
      'Supporting materials:',
      materials,
      '',
      'Output requirements:',
      '- Write as a system prompt/profile for a future assistant.',
      '- Capture role, perspective, domain knowledge, special rules, terminology, skills, and limits.',
      '- Mention uncertainty or missing context rules when useful.',
      '- Do not answer a downstream task.',
      '- Do not include a transcript, analysis notes, or source list unless it is part of the reusable profile.',
    ].join('\n'),
    MAX_PERSON_PROMPT_CHARS,
  );
}

export function getPersonProfileSystemPrompt() {
  return PERSON_PROFILE_SYSTEM_PROMPT;
}
