const WORD_PATTERN = /[\u0621-\u065F\u0670\u0671-\u06D3\u06D5\u06E5\u06E6\u06EE\u06EF\u06FA-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+/g;
const MARKS_PATTERN = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;
const BASE_PREFIXES = ['وبال', 'وكال', 'وفال', 'فبال', 'فكال', 'بال', 'كال', 'وال', 'فال', 'لل', 'ال', 'و', 'ف', 'ب', 'ك', 'ل'];
const PREFIXES = Array.from(new Set([
  ...BASE_PREFIXES,
  ...['و', 'ف'].flatMap((first) => BASE_PREFIXES.map((prefix) => first + prefix)),
])).sort((a, b) => b.length - a.length);
const SINGULAR_SUFFIX = /^(?:ي|نا|ك|كم|كما|ه|ها|هم|هما|هن|ا|ان|ين|ات)?$/;
const PLURAL_SUFFIX = /^(?:هم|هما|هن|كم|كما|ك|نا|ي|ها|ه)?$/;

export const DEFAULT_REPLACEMENTS = {
  singular: 'سيد',
  plural: 'أسياد',
  abstract: 'سيادة',
};

function cleanWord(word) {
  return word.replace(MARKS_PATTERN, '');
}

function normalizeWord(word) {
  return cleanWord(word)
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه');
}

function detectCore(core, cleaned) {
  if (core.startsWith('الوه')) return { type: 'abstract', rootLength: core.length };
  if (core === 'الهيه' && cleaned.includes('ة')) return { type: 'abstract', rootLength: core.length };

  if (core.startsWith('اله')) {
    const rest = core.slice(3);
    const strongPlural = rest.match(/^(ات|ون|ين)(.*)$/);
    if (strongPlural && PLURAL_SUFFIX.test(strongPlural[2])) {
      return { type: 'plural', rootLength: 3 + strongPlural[1].length };
    }
    const pluralSignal = /[آٱ]/.test(cleaned) || cleaned.includes('ة');
    if (pluralSignal) {
      if (rest === '') return { type: 'plural', rootLength: 3 };
      const pluralMatch = rest.match(/^(ه|ت|ات|ين|ون)(.*)$/);
      if (pluralMatch && PLURAL_SUFFIX.test(pluralMatch[2])) {
        return { type: 'plural', rootLength: 3 + pluralMatch[1].length };
      }
    }
    if (SINGULAR_SUFFIX.test(rest)) return { type: 'singular', rootLength: 3 };
  }

  return null;
}

function replacementFor(type, replacements) {
  if (type === 'plural') return replacements.plural;
  if (type === 'abstract') return replacements.abstract;
  return replacements.singular;
}

export function transformWord(token, replacements = DEFAULT_REPLACEMENTS) {
  const cleaned = cleanWord(token);
  if (!cleaned) return null;
  const normalized = normalizeWord(cleaned);
  const candidates = ['', ...PREFIXES];

  for (const prefix of candidates) {
    if (prefix && !normalized.startsWith(prefix)) continue;
    const core = normalized.slice(prefix.length);
    if (core.length < 3) continue;
    const match = detectCore(core, cleaned);
    if (!match) continue;

    const prefixText = cleaned.slice(0, prefix.length);
    const suffix = match.type === 'abstract' ? '' : cleaned.slice(prefix.length + match.rootLength);
    return prefixText + replacementFor(match.type, replacements) + suffix;
  }

  return null;
}

export function filterArabicText(text, options = {}) {
  if (!text || options.enabled === false) return { text: text || '', count: 0 };

  const replacements = {
    singular: (options.singular || DEFAULT_REPLACEMENTS.singular).trim() || DEFAULT_REPLACEMENTS.singular,
    plural: (options.plural || DEFAULT_REPLACEMENTS.plural).trim() || DEFAULT_REPLACEMENTS.plural,
    abstract: (options.abstract || DEFAULT_REPLACEMENTS.abstract).trim() || DEFAULT_REPLACEMENTS.abstract,
  };

  let count = 0;
  const output = text.replace(WORD_PATTERN, (token) => {
    const transformed = transformWord(token, replacements);
    if (transformed === null) return token;
    count += 1;
    return transformed;
  });

  return { text: output, count };
}

export function hasArabicText(text) {
  if (!text) return false;
  const matches = text.match(/[\u0600-\u06FF]/g);
  return Boolean(matches && matches.length > text.length * 0.25);
}
