const CYRILLIC_TRANSLITERATION = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

function transliterateBasic(value) {
  return String(value == null ? '' : value)
    .split('')
    .map((char) => {
      const lower = char.toLowerCase();
      const mapped = CYRILLIC_TRANSLITERATION[lower];
      if (typeof mapped === 'undefined') return char;
      return char === lower ? mapped : mapped.toUpperCase();
    })
    .join('');
}

export function buildPromptFileName(prompt, extension, fallbackBase = 'generated') {
  const ext = String(extension || '')
    .trim()
    .replace(/^\.+/, '')
    .toLowerCase();
  const fallback = String(fallbackBase || 'generated')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'generated';
  const base =
    transliterateBasic(prompt)
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .split('-')
      .filter(Boolean)
      .slice(0, 7)
      .join('-') || fallback;
  const clipped = base.length > 56 ? base.slice(0, 56).replace(/-+$/g, '') : base;
  return ext ? `${clipped || fallback}.${ext}` : clipped || fallback;
}
