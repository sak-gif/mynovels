import { hasArabicText } from './filter.js';

const GOOGLE_ENDPOINT = 'https://translate.googleapis.com/translate_a/single';
const MYMEMORY_ENDPOINT = 'https://api.mymemory.translated.net/get';

function abortError() {
  return new DOMException('تم إلغاء العملية', 'AbortError');
}

function isAbort(error) {
  return error && (error.name === 'AbortError' || error.code === 20);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (!signal) return;
    if (signal.aborted) {
      clearTimeout(timer);
      reject(abortError());
      return;
    }
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(abortError());
    }, { once: true });
  });
}

function proxyUrl(target, settings) {
  const template = (settings.proxyTemplate || '').trim();
  if (!template) return null;
  const encoded = encodeURIComponent(target);
  if (template.includes('{url}')) return template.split('{url}').join(encoded);
  if (template.endsWith('?') || template.endsWith('=') || template.endsWith('&')) return template + encoded;
  if (template.includes('?')) return `${template}&url=${encoded}`;
  return `${template}?url=${encoded}`;
}

function isLocalApp() {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || window.location.port === '8080';
}

function localProxyUrl(target) {
  return `${window.location.origin}/proxy?url=${encodeURIComponent(target)}`;
}

async function fetchText(url, signal, timeout = 30000) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeout);
  const forwardAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw abortError();
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json,text/plain,*/*' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    if (error.name === 'AbortError' && signal?.aborted) throw abortError();
    if (timedOut) throw new Error('انتهت مهلة الاتصال');
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
}

async function requestText(target, settings, signal) {
  const mode = settings.fetchMode || 'auto';
  const targets = [];
  if (mode !== 'proxy') targets.push(target);
  if (mode !== 'direct') {
    if (isLocalApp()) {
      const local = localProxyUrl(target);
      if (!targets.includes(local)) targets.push(local);
    }
    const proxied = proxyUrl(target, settings);
    if (proxied && !targets.includes(proxied)) targets.push(proxied);
  }

  let lastError = null;
  for (const url of targets) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await fetchText(url, signal);
      } catch (error) {
        if (isAbort(error)) throw error;
        lastError = error;
        if (/^HTTP 4\d\d/.test(error.message)) break;
        if (attempt === 0) await sleep(350, signal);
      }
    }
  }
  throw lastError || new Error('تعذر الاتصال بخدمة الترجمة');
}

async function requestJson(target, settings, signal) {
  const text = await requestText(target, settings, signal);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('استجابة الترجمة غير صالحة');
  }
}

function decodeEntities(value) {
  if (!value || !value.includes('&')) return value;
  const area = document.createElement('textarea');
  area.innerHTML = value;
  return area.value;
}

const googleProvider = {
  id: 'google',
  name: 'Google',
  maxChunk: 4000,
  delay: 60,
  async translate(text, { settings, signal }) {
    const url = `${GOOGLE_ENDPOINT}?client=gtx&sl=auto&tl=ar&dt=t&q=${encodeURIComponent(text)}`;
    const data = await requestJson(url, settings, signal);
    if (!Array.isArray(data?.[0])) throw new Error('تعذر قراءة ترجمة Google');
    const translated = data[0]
      .map((part) => (Array.isArray(part) ? part[0] || '' : ''))
      .join('')
      .trim();
    if (!translated) throw new Error('ترجمة Google فارغة');
    return decodeEntities(translated);
  },
};

const myMemoryProvider = {
  id: 'mymemory',
  name: 'MyMemory',
  maxChunk: 450,
  delay: 250,
  async translate(text, { settings, signal }) {
    const url = `${MYMEMORY_ENDPOINT}?q=${encodeURIComponent(text)}&langpair=en%7Car`;
    const data = await requestJson(url, settings, signal);
    const translated = data?.responseData?.translatedText;
    if (!translated || /MYMEMORY WARNING/i.test(translated)) {
      throw new Error(data?.responseDetails || 'تعذر قراءة ترجمة MyMemory');
    }
    return decodeEntities(translated).trim();
  },
};

const libreProvider = {
  id: 'libre',
  name: 'LibreTranslate',
  maxChunk: 1500,
  delay: 120,
  async translate(text, { settings, signal }) {
    const base = (settings.libreEndpoint || '').trim();
    if (!base) throw new Error('لم يتم ضبط رابط LibreTranslate');
    const endpoint = /\/translate\/?$/.test(base) ? base : `${base.replace(/\/+$/, '')}/translate`;
    const body = { q: text, source: 'en', target: 'ar', format: 'text' };
    if (settings.libreApiKey) body.api_key = settings.libreApiKey;

    const controller = new AbortController();
    const forwardAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) throw abortError();
      signal.addEventListener('abort', forwardAbort, { once: true });
    }
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!data?.translatedText) throw new Error(data?.error || 'ترجمة LibreTranslate فارغة');
      return String(data.translatedText).trim();
    } catch (error) {
      if (error.name === 'AbortError' && signal?.aborted) throw abortError();
      throw error;
    } finally {
      if (signal) signal.removeEventListener('abort', forwardAbort);
    }
  },
};

function buildProviders(settings) {
  const choice = settings.translationProvider || 'auto';
  if (choice === 'google') return [googleProvider];
  if (choice === 'mymemory') return [myMemoryProvider];
  if (choice === 'libre') return [libreProvider];
  if (settings.libreEndpoint) return [googleProvider, myMemoryProvider, libreProvider];
  return [googleProvider, myMemoryProvider];
}

function hardSplit(text, maxLength) {
  const parts = [];
  let rest = text.trim();
  while (rest.length > maxLength) {
    let cut = rest.lastIndexOf(' ', maxLength);
    if (cut < Math.floor(maxLength * 0.5)) cut = maxLength;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

async function translateWithProvider(text, provider, context, depth = 0) {
  if (text.length > provider.maxChunk && depth < 12) {
    const pieces = hardSplit(text, provider.maxChunk);
    const results = [];
    for (const piece of pieces) {
      results.push(await translateWithProvider(piece, provider, context, depth + 1));
      await sleep(provider.delay, context.signal);
    }
    return results.join(' ');
  }

  const result = await provider.translate(text, context);
  await sleep(provider.delay, context.signal);
  return result;
}

async function translateChunk(chunk, context) {
  const providers = context.providers;
  let lastError = null;

  for (let attempt = 0; attempt < providers.length; attempt += 1) {
    const index = (context.activeIndex + attempt) % providers.length;
    const provider = providers[index];
    try {
      const translated = await translateWithProvider(chunk, provider, context);
      if (!translated || !translated.replace(/\s+/g, '')) throw new Error('ترجمة فارغة');
      context.activeIndex = index;
      context.providerName = provider.name;
      return translated;
    } catch (error) {
      if (isAbort(error)) throw error;
      lastError = error;
    }
  }

  throw new Error(lastError?.message || 'فشلت الترجمة');
}

export async function translateChapterText(text, options = {}) {
  const settings = options.settings || {};
  const signal = options.signal;
  const onProgress = options.onProgress || (() => {});
  const onPartial = options.onPartial || (() => {});

  if (!text || !text.trim()) throw new Error('لا يوجد نص للترجمة');
  if (hasArabicText(text)) {
    onProgress({ ratio: 1, completed: text.length, total: text.length });
    return { text, provider: 'source', chunks: 0 };
  }

  const providers = buildProviders(settings);
  const primary = providers[0];
  const maxChunk = Math.max(400, Math.min(4000, primary?.maxChunk || 1200));
  const concurrency = primary?.id === 'google' ? 4 : primary?.id === 'libre' ? 3 : 2;

  const paragraphs = text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);

  const chunkTexts = [];
  let buffer = [];
  let bufferLength = 0;
  const flush = () => {
    if (!buffer.length) return;
    chunkTexts.push(buffer.join('\n\n'));
    buffer = [];
    bufferLength = 0;
  };

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChunk) {
      flush();
      chunkTexts.push(paragraph);
      continue;
    }
    const extra = buffer.length ? 2 : 0;
    if (buffer.length && bufferLength + extra + paragraph.length > maxChunk) flush();
    buffer.push(paragraph);
    bufferLength += (buffer.length > 1 ? 2 : 0) + paragraph.length;
  }
  flush();

  const jobs = chunkTexts.map((chunk) => ({ text: chunk, length: chunk.length }));
  const totalChunks = jobs.length;
  const totalChars = paragraphs.reduce((sum, paragraph) => sum + paragraph.length, 0) || text.length;

  const context = {
    settings,
    signal,
    providers,
    activeIndex: 0,
    providerName: providers[0]?.name || '',
  };

  const translatedChunks = new Array(totalChunks).fill(null);
  let completedChars = 0;
  let completedChunks = 0;
  let lastPartial = 0;
  let nextTask = 0;
  let failure = null;

  const emitPartial = (force = false) => {
    const now = Date.now();
    if (!force && now - lastPartial < 1200) return;
    const prefix = [];
    for (const chunk of translatedChunks) {
      if (!chunk) break;
      prefix.push(chunk);
    }
    const ready = prefix.join('\n\n');
    if (!ready) return;
    lastPartial = now;
    onPartial(ready);
  };

  onProgress({ ratio: 0, completed: 0, total: totalChars, chunks: totalChunks, provider: context.providerName });

  const worker = async () => {
    while (!failure && !signal?.aborted) {
      const taskIndex = nextTask;
      nextTask += 1;
      if (taskIndex >= jobs.length) return;
      const job = jobs[taskIndex];

      try {
        const translated = await translateChunk(job.text, context);
        translatedChunks[taskIndex] = translated;
        completedChars += job.length;
        completedChunks += 1;
        onProgress({
          ratio: Math.min(1, completedChars / totalChars),
          completed: completedChars,
          total: totalChars,
          chunks: totalChunks,
          completedChunks,
          provider: context.providerName,
        });
        emitPartial();
      } catch (error) {
        if (isAbort(error)) throw error;
        failure = error;
      }
    }
  };

  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, jobs.length || 1)) }, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    if (isAbort(error)) throw error;
    failure = failure || error;
  }

  if (signal?.aborted) throw abortError();
  if (failure) throw failure;

  onProgress({ ratio: 1, completed: totalChars, total: totalChars, chunks: totalChunks, completedChunks, provider: context.providerName });
  emitPartial(true);

  return {
    text: translatedChunks.map((chunk) => chunk || '').join('\n\n'),
    provider: context.providerName || providers[0]?.name || '',
    chunks: totalChunks,
  };
}
