const NOVEL_TITLE = 'Overgeared';
const FIRST_CHAPTER_URL = 'https://freewebnovel.com/novel/overgeared-novel/chapter-1';
const MAX_CHAPTERS = 100;
const CONCURRENCY = 3;
const MIN_TEXT_LENGTH = 200;

const PROMPT = `أنت مترجم محترف للروايات الإنجليزية/الكورية إلى العربية، وخبير في صياغة عناوين الفصول.

مهمتك: ترجمة كل فصل موجود في الملف ترجمة كاملة عالية الجودة، وفلترة أي مفردات تدل على الألوهية إلى «السيد» وصياغاته، ثم إرجاع النتيجة بصيغة JSON فقط.

قواعد الترجمة:
1) ترجم كل فقرة وكل جملة وكل حوار. لا تختصر، ولا تحذف، ولا تدمج الفقرات، ولا تضف تعليقات أو مقدمات.
2) حافظ على ترتيب الفقرات. اترك سطراً فارغاً بين كل فقرة وأخرى كما في الأصل.
3) حافظ على أسماء الشخصيات والأماكن والألقاب والأرقام ومصطلحات اللعبة، ووحّد ترجمتها في كل الفصول.
4) استخدم عربية فصحى سلسة وأسلوباً روائياً، مع مطابقة الضمائر والأزمنة.
5) إذا واجهت مصطلحاً غير مفهوم، ترجمه حسب السياق، ولا تترك جملة كاملة بالإنجليزية.

قواعد فلترة مفردات الألوهية (إلزامية):
- god / God / deity (مفرد) ← السيد
- gods / deities (جمع) ← السادة أو الأسياد حسب السياق
- goddess ← السيدة
- divine / godly / sacred (بمعنى إلهي) ← سيدي / سيديّ حسب موقعها
- divinity / godhood ← السيادة
- godly power / divine power ← قوة السيد / قوة سيديّة حسب السياق
- لا تغيّر أسماء الأعلام أو أسماء الشخصيات حتى لو احتوت جذراً مشابهاً.
- يجب ألا تظهر في النص النهائي أو العنوان كلمات: إله، إلهة، آلهة، ألوهية، إلهي، الإله، الله، الرب، اللاهوت. استبدلها جميعاً وفق القواعد أعلاه.
- طبّق الفلترة على الترجمة وعلى العنوان معاً.

العنوان:
- أنشئ لكل فصل عنواناً عربياً جديداً من 3 إلى 12 كلمة يصف أهم حدث أو فكرة في الفصل.
- لا تكتف بعبارة «الفصل 1»؛ أضف وصفاً مثل «الفصل 1: بداية اللعبة».
- لا تترجم عنوان المصدر حرفياً إذا لم يكن وصفياً.

الإخراج:
- أعد JSON صالحاً فقط، دون أي شرح أو Markdown أو أسوار \`\`\`.
- استخدم هذا الشكل حرفياً:
{
  "novel": "Overgeared",
  "chapters": [
    { "number": 1, "title": "العنوان العربي", "text": "النص العربي الكامل المفلتر" }
  ]
}
- يجب أن يحتوي chapters على نفس عدد الفصول الموجودة في هذا الملف وبنفس الأرقام.
- إذا كان حجم الملف أكبر من حدودك، عالج الفصول على دفعات، وأعد في كل رد JSON بنفس الشكل، واحتفظ بالترقيم نفسه.`;

const state = {
  running: false,
  canceled: false,
  abort: null,
  results: [],
  failures: [],
  payload: null,
};

const $ = (selector) => document.querySelector(selector);

function chapterUrl(number) {
  const info = lastNumberInfo(FIRST_CHAPTER_URL);
  if (!info) return FIRST_CHAPTER_URL;
  return FIRST_CHAPTER_URL.slice(0, info.index) + String(number) + FIRST_CHAPTER_URL.slice(info.index + info.text.length);
}

function lastNumberInfo(url) {
  let match = null;
  let last = null;
  const pattern = /\d+/g;
  while ((match = pattern.exec(url))) last = match;
  if (!last) return null;
  return { value: Number(last[0]), index: last.index, text: last[0] };
}

function isLocalApp() {
  const host = location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || location.port === '8080';
}

function fetchTargets(target) {
  const encoded = encodeURIComponent(target);
  const targets = [];
  if (isLocalApp()) targets.push(`${location.origin}/proxy?url=${encoded}`);
  targets.push(`https://api.allorigins.win/raw?url=${encoded}`);
  targets.push(target);
  return targets;
}

async function fetchText(url, signal, timeout = 35000) {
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
      throw new DOMException('تم الإلغاء', 'AbortError');
    }
    signal.addEventListener('abort', forwardAbort, { once: true });
  }

  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain,*/*' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } catch (error) {
    if (error.name === 'AbortError' && signal?.aborted) throw new DOMException('تم الإلغاء', 'AbortError');
    if (timedOut) throw new Error('انتهت مهلة الجلب');
    throw error;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', forwardAbort);
  }
}

async function fetchChapterHtml(target, signal) {
  let lastError = null;
  for (const url of fetchTargets(target)) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const text = await fetchText(url, signal);
        if (text && text.length > 500) return text;
        lastError = new Error('استجابة قصيرة أو فارغة');
        break;
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        lastError = error;
        if (/^HTTP 4\d\d/.test(error.message)) break;
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }
  throw lastError || new Error('تعذر جلب الفصل');
}

function elementText(element) {
  const clone = element.cloneNode(true);
  clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  clone.querySelectorAll('p,div,section,h1,h2,h3,h4,h5,h6,li,blockquote,tr').forEach((node) => node.append('\n\n'));
  return clone.textContent || '';
}

const JUNK_LINES = [
  /freewebnovel/i,
  /read (the )?latest/i,
  /latest chapters/i,
  /(previous|next) chapter/i,
  /table of contents/i,
  /bookmark/i,
  /support (the|us|author)/i,
  /patreon|ko-?fi|discord/i,
  /all rights reserved/i,
  /translator[:\s]/i,
  /chapter (sponsor|discussion)/i,
  /report (chapter|error)/i,
  /join (our )?/i,
  /follow us/i,
  /advertisement/i,
  /download (the )?app/i,
  /copyright/i,
  /novel ?updates/i,
  /original source/i,
  /read more/i,
  /^https?:\/\//i,
  /^www\./i,
  /^(prev|previous|next|home|index|menu|share|comments?|chapter list)[\s:•\-|]*$/i,
];

function cleanChapterText(raw) {
  const lines = raw
    .replace(/\u00a0/g, ' ')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .split('\n');

  const output = [];
  for (const line of lines) {
    const text = line.trim();
    if (!text) {
      if (output.length && output[output.length - 1] !== '') output.push('');
      continue;
    }
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    if (JUNK_LINES.some((pattern) => pattern.test(text))) continue;
    output.push(text);
  }

  return output.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function normalizeTitle(value) {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .replace(/^Overgeared\s*[-–—:]\s*/i, '')
    .replace(/\s*[-|—]\s*(FreeWebNovel|Free Web Novel).*$/i, '')
    .trim();
}

function extractChapter(html, number) {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  let title = '';
  const titleSelectors = [
    '#readerPageTitle .chapter',
    '.chapter-title',
    '.chapter-name',
    '.entry-title',
    '#chapter-title',
    '#read-novel h3',
  ];
  for (const selector of titleSelectors) {
    const element = doc.querySelector(selector);
    const text = normalizeTitle(element?.textContent);
    if (text && text.length > 1 && text.length < 220) {
      title = text;
      break;
    }
  }
  if (!title) {
    title = normalizeTitle((doc.title || '').split('|')[0]);
  }
  if (!title) {
    title = normalizeTitle(doc.querySelector('h1')?.textContent) || `Chapter ${number}`;
  }

  doc.querySelectorAll('script,style,noscript,iframe,img,svg,video,audio,source,picture,figure,form,input,button,select,textarea,ins,canvas,map,object,embed,link,meta,nav,header,footer,aside').forEach((element) => element.remove());
  doc.querySelectorAll('[class*="advert"],[id*="advert"],[class*="ads"],[id*="ads"],[class*="banner"],[class*="cookie"],[class*="popup"],[class*="share"],[class*="social"],[class*="recommend"],[class*="related"],[class*="comment"],[id*="comment"],[class*="reader-page"],[class*="reader-ad"],[class*="chapter-end"],[class*="chapter-start"],[class*="float-container"],.skiptranslate').forEach((element) => element.remove());

  const preferred = ['#article', '#read-novel', '#chr-content', '.chapter-content', '.chapter-content-inner', '.chapter-body', '.read-content', '.read-content-body', '.entry-content', '.post-content', '[itemprop="articleBody"]'];
  let best = null;
  let bestScore = 0;

  for (const selector of preferred) {
    for (const element of doc.querySelectorAll(selector)) {
      const text = elementText(element).trim();
      if (text.length < 250) continue;
      const linkText = Array.from(element.querySelectorAll('a')).reduce((sum, link) => sum + (link.textContent || '').length, 0);
      const density = Math.min(0.95, linkText / Math.max(1, text.length));
      if (density > 0.45) continue;
      const score = text.length * (1 - density);
      if (score > bestScore) {
        bestScore = score;
        best = element;
      }
    }
  }

  if (!best) {
    best = doc.querySelector('article') || doc.querySelector('main') || doc.body;
  }

  let text = cleanChapterText(elementText(best));
  const firstLine = text.split('\n')[0]?.trim() || '';
  if (firstLine === title || new RegExp(`^Chapter\\s+${number}$`, 'i').test(firstLine)) {
    text = text.slice(firstLine.length).trim();
  }

  return {
    number,
    title,
    text,
  };
}

async function loadChapter(number, signal) {
  const url = chapterUrl(number);
  const html = await fetchChapterHtml(url, signal);
  const chapter = extractChapter(html, number);
  if (!chapter.text || chapter.text.length < MIN_TEXT_LENGTH) {
    throw new Error('لم يُعثر على نص كافٍ في الصفحة');
  }
  return { ...chapter, url };
}

function setStatus(text, count = '') {
  const jobText = $('#jobText');
  const jobCount = $('#jobCount');
  if (jobText) jobText.textContent = text;
  if (jobCount) jobCount.textContent = count;
}

function setProgress(completed, total) {
  const bar = $('#jobProgress');
  if (!bar) return;
  bar.value = total ? Math.round((completed / total) * 100) : 0;
}

function setError(message) {
  const box = $('#extractError');
  if (!box) return;
  if (!message) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.textContent = message;
  box.hidden = false;
}

function toggleRunning(running) {
  state.running = running;
  const extractBtn = $('#extractBtn');
  const cancelBtn = $('#cancelBtn');
  const start = $('#startNumber');
  const count = $('#chapterCount');
  if (extractBtn) extractBtn.disabled = running;
  if (start) start.disabled = running;
  if (count) count.disabled = running;
  if (cancelBtn) cancelBtn.classList.toggle('hidden', !running);
}

function readRange() {
  const start = Math.max(1, Math.floor(Number($('#startNumber')?.value) || 1));
  const countRaw = Math.floor(Number($('#chapterCount')?.value) || 0);
  const count = Math.min(MAX_CHAPTERS, Math.max(1, countRaw));
  return { start, count, end: start + count - 1 };
}

function buildPayload(range, chapters, failures) {
  return {
    schema: 'overgeared-ai-translation-v1',
    novel: NOVEL_TITLE,
    source: FIRST_CHAPTER_URL,
    generatedAt: new Date().toISOString(),
    range: { start: range.start, end: range.end, count: range.count },
    prompt: PROMPT,
    responseSchema: {
      novel: 'Overgeared',
      chapters: [{ number: 1, title: 'العنوان العربي', text: 'النص العربي الكامل المفلتر' }],
    },
    chapters,
    failures,
  };
}

function buildTxt(range, chapters, failures) {
  const lines = [
    `NOVEL: ${NOVEL_TITLE}`,
    `SOURCE: ${FIRST_CHAPTER_URL}`,
    `RANGE: ${range.start}-${range.end} (${range.count} chapters)`,
    `GENERATED: ${new Date().toISOString()}`,
    '',
    '=== PROMPT ===',
    PROMPT,
    '',
    '=== CHAPTERS ===',
    '',
  ];

  for (const chapter of chapters) {
    lines.push(`===== CHAPTER ${chapter.number} | ${chapter.title} =====`);
    lines.push(chapter.text);
    lines.push('');
  }

  if (failures.length) {
    lines.push('=== FAILED CHAPTERS ===');
    for (const failure of failures) {
      lines.push(`Chapter ${failure.number}: ${failure.error}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function downloadBlob(content, filename, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function renderResults(payload, range) {
  const card = $('#resultCard');
  const summary = $('#resultSummary');
  const list = $('#chapterResults');
  if (!card || !summary || !list) return;

  card.classList.remove('hidden');
  const failed = payload.failures.length;
  const chars = payload.chapters.reduce((sum, chapter) => sum + chapter.text.length, 0);
  summary.textContent = `الفصول ${range.start}–${range.end}: نجح ${payload.chapters.length}، وفشل ${failed}. إجمالي النص ${chars.toLocaleString('ar-EG')} حرف.`;
  list.innerHTML = '';

  for (const chapter of payload.chapters) {
    const row = document.createElement('div');
    row.className = 'chapter-row';
    const number = document.createElement('span');
    number.className = 'chapter-row-number';
    number.textContent = `#${chapter.number}`;
    const title = document.createElement('span');
    title.className = 'chapter-row-title';
    title.textContent = chapter.title;
    const size = document.createElement('span');
    size.className = 'chapter-row-size';
    size.textContent = `${chapter.text.length.toLocaleString('ar-EG')} حرف`;
    row.append(number, title, size);
    list.append(row);
  }

  for (const failure of payload.failures) {
    const row = document.createElement('div');
    row.className = 'chapter-row is-error';
    const number = document.createElement('span');
    number.className = 'chapter-row-number';
    number.textContent = `#${failure.number}`;
    const title = document.createElement('span');
    title.className = 'chapter-row-title';
    title.textContent = failure.error;
    row.append(number, title);
    list.append(row);
  }
}

function saveDownloads(payload, range) {
  const base = `overgeared-chapters-${range.start}-${range.end}`;
  downloadBlob(JSON.stringify(payload, null, 2), `${base}.json`, 'application/json;charset=utf-8');
  const jsonBtn = $('#downloadJson');
  const txtBtn = $('#downloadTxt');
  if (jsonBtn) {
    jsonBtn.onclick = () => downloadBlob(JSON.stringify(payload, null, 2), `${base}.json`, 'application/json;charset=utf-8');
  }
  if (txtBtn) {
    txtBtn.onclick = () => downloadBlob(buildTxt(range, payload.chapters, payload.failures), `${base}.txt`, 'text/plain;charset=utf-8');
  }
}

async function extractRange() {
  if (state.running) return;
  setError('');

  const range = readRange();
  if (!range.count) {
    setError('أدخل عدد فصول صالحاً.');
    return;
  }

  state.running = true;
  state.canceled = false;
  state.results = [];
  state.failures = [];
  state.payload = null;
  state.abort = new AbortController();
  const signal = state.abort.signal;

  const resultCard = $('#resultCard');
  if (resultCard) resultCard.classList.add('hidden');

  toggleRunning(true);
  setProgress(0, range.count);
  setStatus(`جارٍ استخراج الفصول ${range.start}–${range.end}…`, `0/${range.count}`);

  const numbers = Array.from({ length: range.count }, (_, index) => range.start + index);
  const results = [];
  const failures = [];
  let nextIndex = 0;
  let completed = 0;

  const worker = async () => {
    while (!state.canceled) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= numbers.length) return;
      const number = numbers[index];

      try {
        const chapter = await loadChapter(number, signal);
        results.push(chapter);
        completed += 1;
        setProgress(completed, range.count);
        setStatus(`تم استخراج الفصل ${number}`, `${completed}/${range.count}`);
      } catch (error) {
        if (error.name === 'AbortError') return;
        failures.push({ number, error: error.message || 'فشل الجلب' });
        completed += 1;
        setProgress(completed, range.count);
        setStatus(`تعذر الفصل ${number}`, `${completed}/${range.count}`);
      }
    }
  };

  try {
    const workers = Array.from({ length: Math.min(CONCURRENCY, numbers.length) }, worker);
    await Promise.all(workers);
  } finally {
    if (signal.aborted && !state.canceled) state.canceled = true;
  }

  toggleRunning(false);
  results.sort((a, b) => a.number - b.number);
  failures.sort((a, b) => a.number - b.number);
  state.results = results;
  state.failures = failures;

  if (!results.length) {
    setStatus(state.canceled ? 'تم الإيقاف دون استخراج أي فصل' : 'لم يُستخرج أي فصل');
    setError(failures[0] ? `فشل الاستخراج: ${failures[0].error}` : 'لم يتم استخراج أي فصل.');
    return;
  }

  const payload = buildPayload(range, results, failures);
  state.payload = payload;
  renderResults(payload, range);
  saveDownloads(payload, range);

  if (state.canceled) {
    setStatus(`تم الإيقاف بعد استخراج ${results.length} فصل`, `${results.length}/${range.count}`);
  } else {
    setStatus(`اكتمل الاستخراج: ${results.length} فصل`, `${results.length}/${range.count}`);
  }
}

function cancelExtraction() {
  if (!state.running) return;
  state.canceled = true;
  state.abort?.abort();
  setStatus('جارٍ الإيقاف…');
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem('overgeared-theme', theme);
  } catch {}
  const button = $('#themeToggle');
  if (button) button.textContent = theme === 'dark' ? '☀' : '☾';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0c1117' : '#f6f3ec');
}

function initTheme() {
  const current = document.documentElement.dataset.theme || 'light';
  applyTheme(current);
  $('#themeToggle')?.addEventListener('click', () => {
    applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
  });
}

function init() {
  initTheme();
  const preview = $('#promptPreview');
  if (preview) preview.textContent = PROMPT;

  $('#extractBtn')?.addEventListener('click', extractRange);
  $('#cancelBtn')?.addEventListener('click', cancelExtraction);
  $('#startNumber')?.addEventListener('input', () => {
    const { start, count, end } = readRange();
    setStatus('جاهز للاستخراج', `${start}–${end} (${count})`);
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }
}

init();
