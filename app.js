import { Storage, makeId } from './storage.js';
import { translateChapterText } from './translator.js';
import { filterArabicText, DEFAULT_REPLACEMENTS } from './filter.js';

const SETTINGS_KEY = 'mynovels-settings-v1';
const DEFAULT_PROXY = 'https://api.allorigins.win/raw?url={url}';

const $ = (selector, root = document) => root.querySelector(selector);

const defaults = {
  theme: window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  fontSize: 20,
  lineHeight: 1.9,
  autoTranslate: true,
  filterEnabled: true,
  singular: DEFAULT_REPLACEMENTS.singular,
  plural: DEFAULT_REPLACEMENTS.plural,
  abstract: DEFAULT_REPLACEMENTS.abstract,
  fetchMode: 'auto',
  proxyTemplate: DEFAULT_PROXY,
  translationProvider: 'auto',
  libreEndpoint: '',
  libreApiKey: '',
};

const state = {
  settings: loadSettings(),
  novels: [],
  currentNovel: null,
  currentChapter: null,
  currentNumber: null,
  loadToken: 0,
  translating: false,
  translationAbort: null,
  translationChapter: null,
  translationProgress: 0,
  translationLabel: '',
};

let toastTimer = null;

function loadSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    return { ...defaults, ...stored };
  } catch {
    return { ...defaults };
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {}
}

function applyReadingSettings() {
  const root = document.documentElement;
  root.dataset.theme = state.settings.theme;
  root.style.setProperty('--reader-font-size', `${state.settings.fontSize}px`);
  root.style.setProperty('--reader-line-height', String(state.settings.lineHeight));
  const themeMeta = $('meta[name="theme-color"]');
  if (themeMeta) themeMeta.setAttribute('content', state.settings.theme === 'dark' ? '#0c1117' : '#f6f3ec');
  syncThemeButtons();
  syncReaderToolLabels();
}

function syncThemeButtons() {
  const dark = state.settings.theme === 'dark';
  for (const button of document.querySelectorAll('[data-theme-toggle]')) {
    button.textContent = dark ? '☀' : '☾';
    button.setAttribute('aria-label', dark ? 'التبديل إلى الوضع النهاري' : 'التبديل إلى الوضع المظلم');
  }
  for (const button of document.querySelectorAll('[data-theme-set]')) {
    button.classList.toggle('active', button.dataset.themeSet === state.settings.theme);
  }
}

function syncReaderToolLabels() {
  const fontLabel = $('#fontLabel');
  const lineLabel = $('#lineLabel');
  const settingFontSize = $('#settingFontSize');
  const settingFontSizeVal = $('#settingFontSizeVal');
  const settingLineHeight = $('#settingLineHeight');
  const settingLineHeightVal = $('#settingLineHeightVal');
  if (fontLabel) fontLabel.textContent = String(state.settings.fontSize);
  if (lineLabel) lineLabel.textContent = state.settings.lineHeight.toFixed(1);
  if (settingFontSize) settingFontSize.value = String(state.settings.fontSize);
  if (settingFontSizeVal) settingFontSizeVal.textContent = String(state.settings.fontSize);
  if (settingLineHeight) settingLineHeight.value = String(state.settings.lineHeight);
  if (settingLineHeightVal) settingLineHeightVal.textContent = state.settings.lineHeight.toFixed(1);
}

function toggleTheme() {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  saveSettings();
  applyReadingSettings();
}

function changeFont(delta) {
  const next = Math.min(34, Math.max(14, state.settings.fontSize + delta));
  state.settings.fontSize = next;
  saveSettings();
  applyReadingSettings();
}

function changeLineHeight(delta) {
  const next = Math.min(2.6, Math.max(1.4, Math.round((state.settings.lineHeight + delta) * 10) / 10));
  state.settings.lineHeight = next;
  saveSettings();
  applyReadingSettings();
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeNovelUrl(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (value.startsWith('//')) value = `https:${value}`;
  else if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) value = `https://${value}`;
  return value;
}

function lastNumberInfo(url) {
  let match = null;
  let last = null;
  const pattern = /\d+/g;
  while ((match = pattern.exec(url))) last = match;
  if (!last) return null;
  return {
    value: Number(last[0]),
    index: last.index,
    text: last[0],
  };
}

function chapterUrlFor(novel, number) {
  const info = lastNumberInfo(novel.firstUrl);
  if (!info) return novel.firstUrl;
  const digits = String(number).padStart(info.text.length, '0');
  return novel.firstUrl.slice(0, info.index) + digits + novel.firstUrl.slice(info.index + info.text.length);
}

function showToast(message, type = 'info', duration = 3600) {
  const toast = $('#toast');
  if (!toast) return;
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.dataset.type = type;
  toast.classList.add('show');
  toastTimer = setTimeout(() => toast.classList.remove('show'), duration);
}

function showLoading(text) {
  const overlay = $('#loadingOverlay');
  const label = $('#loadingText');
  if (label) label.textContent = text || 'جارٍ العمل…';
  overlay?.classList.remove('hidden');
  overlay?.setAttribute('aria-hidden', 'false');
}

function hideLoading() {
  const overlay = $('#loadingOverlay');
  overlay?.classList.add('hidden');
  overlay?.setAttribute('aria-hidden', 'true');
}

function showLibraryView() {
  $('#libraryView')?.classList.remove('hidden');
  $('#readerView')?.classList.add('hidden');
  document.body.classList.remove('reading');
}

function showReaderView() {
  $('#libraryView')?.classList.add('hidden');
  $('#readerView')?.classList.remove('hidden');
  document.body.classList.add('reading');
  $('#readerTop')?.classList.remove('hidden-top');
}

async function refreshLibrary() {
  try {
    const novels = await Storage.listNovels();
    state.novels = await Promise.all(
      novels.map(async (novel) => ({
        ...novel,
        chapterCount: await Storage.countChapters(novel.id),
      }))
    );
    renderLibrary();
  } catch (error) {
    showToast(`تعذر قراءة المكتبة: ${error.message}`, 'error');
  }
}

function renderLibrary() {
  const list = $('#novelList');
  const empty = $('#libraryEmpty');
  const count = $('#libraryCount');
  if (!list) return;
  if (count) count.textContent = state.novels.length ? `${state.novels.length} رواية` : '';
  empty?.classList.toggle('hidden', state.novels.length > 0);
  list.classList.toggle('hidden', state.novels.length === 0);
  list.innerHTML = '';

  for (const novel of state.novels) {
    let host = '';
    try {
      host = new URL(novel.firstUrl).hostname;
    } catch {}
    const card = document.createElement('article');
    card.className = 'novel-card';
    card.dataset.id = novel.id;
    card.innerHTML = `
      <div class="novel-card-body">
        <h3>${escapeHtml(novel.name)}</h3>
        <p class="novel-meta">${novel.chapterCount || 0} فصل محفوظ • آخر قراءة: الفصل ${novel.lastReadNumber || novel.firstNumber || 1}</p>
        <p class="novel-url" dir="ltr">${escapeHtml(host)}</p>
      </div>
      <div class="novel-card-actions">
        <button class="primary-btn" type="button" data-open>متابعة القراءة</button>
        <button class="icon-btn danger" type="button" data-delete aria-label="حذف الرواية">🗑</button>
      </div>
    `;
    card.querySelector('[data-open]').addEventListener('click', () => openNovel(novel));
    card.querySelector('[data-delete]').addEventListener('click', () => deleteNovel(novel));
    list.append(card);
  }
}

async function deleteNovel(novel) {
  const confirmed = window.confirm(`حذف «${novel.name}» وكل فصولها المحفوظة؟ لا يمكن التراجع.`);
  if (!confirmed) return;
  try {
    showLoading('جارٍ حذف الرواية…');
    await Storage.deleteNovel(novel.id);
    await refreshLibrary();
    showToast('تم حذف الرواية');
  } catch (error) {
    showToast(`تعذر الحذف: ${error.message}`, 'error');
  } finally {
    hideLoading();
  }
}

async function openNovel(novel) {
  if (!novel) return;
  state.currentNovel = novel;
  const startNumber = Number(novel.lastReadNumber) || Number(novel.firstNumber) || 1;
  showReaderView();
  await loadChapter(startNumber);
}

function updateReaderHeader() {
  if (!state.currentNovel) return;
  const label = $('#readerNovelName');
  const chapterLabel = $('#readerChapterLabel');
  if (label) label.textContent = state.currentNovel.name;
  if (chapterLabel) chapterLabel.textContent = `الفصل ${state.currentNumber ?? ''}`;
  const jump = $('#jumpInput');
  if (jump) jump.value = state.currentNumber ?? '';
  const prev = $('#prevChapter');
  if (prev) prev.disabled = !state.currentNumber || state.currentNumber <= 1;
}

function abortTranslation() {
  if (state.translationAbort) {
    state.translationAbort.abort();
    state.translationAbort = null;
  }
  state.translating = false;
  state.translationChapter = null;
  state.translationProgress = 0;
}

function pickChapterText(chapter) {
  if (chapter.finalText) return { text: chapter.finalText, lang: 'ar', kind: 'final' };
  if (chapter.translatedText) return { text: chapter.translatedText, lang: 'ar', kind: 'translated' };
  return { text: chapter.originalText || '', lang: 'en', kind: 'original' };
}

function renderChapter(chapter, options = {}) {
  if (!chapter) return;
  state.currentChapter = chapter;
  const content = $('#chapterContent');
  const title = $('#chapterTitle');
  const picked = pickChapterText(chapter);

  if (title) title.textContent = chapter.title || `الفصل ${chapter.number}`;
  if (content) {
    content.textContent = picked.text || 'لا يوجد نص لعرضه.';
    content.dir = picked.lang === 'ar' ? 'rtl' : 'ltr';
    content.classList.toggle('ltr', picked.lang !== 'ar');
  }
  renderChapterStatus(chapter);

  if (options.scroll) {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }
}

function statusPill(text, tone = '') {
  const pill = document.createElement('span');
  pill.className = `status-pill ${tone}`.trim();
  pill.textContent = text;
  return pill;
}

function actionButton(text, action, tone = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `status-action ${tone}`.trim();
  button.dataset.action = action;
  button.textContent = text;
  return button;
}

function renderChapterStatus(chapter) {
  const container = $('#chapterStatus');
  if (!container) return;
  container.innerHTML = '';
  if (!chapter) return;

  if (state.translating && state.translationChapter === chapter) {
    container.classList.add('is-busy');
    container.append(statusPill('جارٍ الترجمة إلى العربية…', 'busy'));
    const bar = document.createElement('progress');
    bar.max = 100;
    bar.value = Math.round((state.translationProgress || 0) * 100);
    bar.className = 'translation-progress';
    bar.setAttribute('aria-label', 'تقدم الترجمة');
    container.append(bar);
    const note = document.createElement('span');
    note.className = 'status-note';
    note.textContent = state.translationLabel ? `${state.translationLabel} • ${Math.round((state.translationProgress || 0) * 100)}%` : `${Math.round((state.translationProgress || 0) * 100)}%`;
    container.append(note);
    container.append(actionButton('إيقاف', 'cancel'));
    return;
  }

  container.classList.remove('is-busy');

  if (!chapter.originalText && chapter.error) {
    container.append(statusPill('تعذر جلب الفصل', 'error'));
    container.append(actionButton('إعادة المحاولة', 'refresh'));
    return;
  }

  if (!chapter.translatedText) {
    container.append(statusPill('النص الأصلي — لم تُترجم بعد', 'warn'));
    if (navigator.onLine) container.append(actionButton('ترجم الآن', 'translate', 'primary'));
    else {
      const note = document.createElement('span');
      note.className = 'status-note';
      note.textContent = 'ستتوفر الترجمة عند الاتصال بالإنترنت';
      container.append(note);
    }
    container.append(actionButton('تحديث المصدر', 'refresh'));
    return;
  }

  const partial = chapter.status === 'partial' || chapter.status === 'error';
  const filtered = state.settings.filterEnabled;
  container.append(statusPill(partial ? 'ترجمة جزئية' : filtered ? 'عربي مفلتر' : 'عربي', partial ? 'warn' : 'ok'));

  if (filtered && !partial) {
    const note = document.createElement('span');
    note.className = 'status-note';
    note.textContent = `${chapter.filterCount || 0} استبدال`;
    container.append(note);
  }

  if (partial && navigator.onLine) container.append(actionButton('استكمال الترجمة', 'translate', 'primary'));
  container.append(actionButton('إعادة الترجمة', 'retranslate'));
  container.append(actionButton('تحديث المصدر', 'refresh'));
}

function renderOfflineChapter(number) {
  const content = $('#chapterContent');
  const title = $('#chapterTitle');
  const status = $('#chapterStatus');
  if (title) title.textContent = `الفصل ${number}`;
  if (content) {
    content.dir = 'rtl';
    content.textContent = 'هذا الفصل غير محفوظ على جهازك، ولا يوجد اتصال بالإنترنت لجلب الترجمة. افتحه مرة واحدة أثناء الاتصال ليصبح متاحاً دون إنترنت.';
  }
  if (status) {
    status.innerHTML = '';
    status.append(statusPill('غير متاح دون اتصال', 'warn'));
    status.append(actionButton('إعادة المحاولة', 'refresh'));
  }
}

function renderFetchError(number, error) {
  const content = $('#chapterContent');
  const title = $('#chapterTitle');
  const status = $('#chapterStatus');
  if (title) title.textContent = `الفصل ${number}`;
  if (content) {
    content.dir = 'rtl';
    content.textContent = `تعذر جلب الفصل أو استخراج نصه.\n\n${error.message}\n\nجرّب «تحديث المصدر»، أو اضبط وسيط CORS من الإعدادات.`;
  }
  if (status) {
    status.innerHTML = '';
    status.append(statusPill('فشل الجلب', 'error'));
    status.append(actionButton('إعادة المحاولة', 'refresh', 'primary'));
  }
}

async function finalizeChapter(chapter, options = {}) {
  if (!chapter?.translatedText) return false;
  const result = filterArabicText(chapter.translatedText, {
    enabled: state.settings.filterEnabled,
    singular: state.settings.singular,
    plural: state.settings.plural,
    abstract: state.settings.abstract,
  });
  const changed = chapter.finalText !== result.text || chapter.filterCount !== result.count;
  chapter.finalText = result.text;
  chapter.filterCount = result.count;
  chapter.filteredAt = new Date().toISOString();
  if (!chapter.status || chapter.status === 'translated' || chapter.status === 'filtered') {
    chapter.status = 'filtered';
  }
  if (options.status) chapter.status = options.status;
  if (changed && options.save !== false && state.currentNovel) {
    await Storage.putChapter(state.currentNovel.id, chapter);
  }
  return changed;
}

async function loadChapter(number, options = {}) {
  if (!state.currentNovel) return;
  const novel = state.currentNovel;
  const token = ++state.loadToken;
  abortTranslation();
  state.currentNumber = number;
  state.currentChapter = null;
  updateReaderHeader();

  const title = $('#chapterTitle');
  const content = $('#chapterContent');
  const status = $('#chapterStatus');
  if (title) title.textContent = `الفصل ${number}`;
  if (content) {
    content.dir = 'rtl';
    content.textContent = 'جارٍ فتح الفصل…';
  }
  if (status) {
    status.innerHTML = '';
    status.append(statusPill('جارٍ التحميل…', 'busy'));
  }
  if (options.scroll !== false) window.scrollTo({ top: 0, behavior: 'auto' });

  let stored = null;
  try {
    stored = await Storage.getChapter(novel.id, number);
  } catch (error) {
    showToast(`تعذر قراءة التخزين: ${error.message}`, 'error');
  }

  if (stored) {
    await finalizeChapter(stored);
    if (token !== state.loadToken) return;
    renderChapter(stored, { scroll: options.scroll });
    await touchNovelRead(novel, number);
    if (state.settings.autoTranslate && navigator.onLine && !stored.translatedText) {
      startTranslation(stored, token);
    }
    return;
  }

  if (!navigator.onLine) {
    renderOfflineChapter(number);
    return;
  }

  try {
    const url = chapterUrlFor(novel, number);
    const html = await fetchChapterHtml(url);
    if (token !== state.loadToken) return;
    const extracted = extractChapter(html, number);
    if (!extracted.text || extracted.text.length < 80) {
      throw new Error('لم يُعثر على نص الفصل. قد يكون الموقع محمياً أو تغيّر هيكله.');
    }

    const fresh = {
      number,
      url,
      title: extracted.title || `الفصل ${number}`,
      originalText: extracted.text,
      translatedText: '',
      finalText: '',
      status: 'original',
      translationProvider: '',
      filterCount: 0,
      fetchedAt: new Date().toISOString(),
      translatedAt: '',
      filteredAt: '',
      error: '',
    };

    await Storage.putChapter(novel.id, fresh);
    if (token !== state.loadToken) return;
    state.currentChapter = fresh;
    renderChapter(fresh, { scroll: false });
    await touchNovelRead(novel, number);

    if (state.settings.autoTranslate) startTranslation(fresh, token);
  } catch (error) {
    if (token !== state.loadToken) return;
    if (stored) {
      renderChapter(stored);
      showToast(`تعذر تحديث الفصل: ${error.message}`, 'error');
    } else {
      renderFetchError(number, error);
      showToast(error.message, 'error');
    }
  }
}

async function touchNovelRead(novel, number) {
  try {
    novel.lastReadNumber = number;
    await Storage.putNovel(novel);
    const local = state.novels.find((item) => item.id === novel.id);
    if (local) {
      local.lastReadNumber = number;
      local.updatedAt = novel.updatedAt;
    }
  } catch {}
}

function startTranslation(chapter, token, options = {}) {
  if (!chapter?.originalText || state.translating) return;
  const novelId = state.currentNovel?.id;
  if (!novelId) return;
  if (!navigator.onLine) {
    showToast('يلزم اتصال بالإنترنت للترجمة', 'error');
    return;
  }

  const keepOld = Boolean(chapter.finalText);
  if (options.reset) {
    chapter.error = '';
    if (!keepOld) chapter.status = chapter.translatedText ? 'partial' : 'original';
  }

  const controller = new AbortController();
  state.translationAbort = controller;
  state.translating = true;
  state.translationChapter = chapter;
  state.translationProgress = 0;
  state.translationLabel = '';
  renderChapterStatus(chapter);

  let lastSave = 0;
  const persistPartial = (text) => {
    if (keepOld) return;
    chapter.translatedText = text;
    chapter.status = 'partial';
    if (token === state.loadToken && state.currentChapter === chapter) {
      renderChapter(chapter);
    }
    const now = Date.now();
    if (now - lastSave > 1800) {
      lastSave = now;
      Storage.putChapter(novelId, chapter).catch(() => {});
    }
  };

  const run = async () => {
    try {
      const result = await translateChapterText(chapter.originalText, {
        settings: state.settings,
        signal: controller.signal,
        onProgress: (progress) => {
          if (token !== state.loadToken) return;
          state.translationProgress = progress.ratio || 0;
          state.translationLabel = progress.provider || '';
          renderChapterStatus(chapter);
        },
        onPartial: persistPartial,
      });

      chapter.translatedText = result.text;
      chapter.translationProvider = result.provider;
      chapter.translatedAt = new Date().toISOString();
      chapter.error = '';
      chapter.status = 'translated';
      await finalizeChapter(chapter, { status: 'filtered', save: false });
      await Storage.putChapter(novelId, chapter);
      if (token === state.loadToken) {
        renderChapter(chapter);
        showToast(state.settings.filterEnabled ? `تمت الترجمة والفلترة (${chapter.filterCount || 0} استبدال)` : 'تمت الترجمة');
      }
    } catch (error) {
      if (error.name === 'AbortError') {
        if (!keepOld && chapter.translatedText) chapter.status = 'partial';
        await finalizeChapter(chapter, { save: false }).catch(() => {});
        Storage.putChapter(novelId, chapter).catch(() => {});
        if (token === state.loadToken) {
          renderChapter(chapter);
          showToast(keepOld ? 'تم إيقاف إعادة الترجمة، وبقيت النسخة السابقة' : 'تم إيقاف الترجمة، وحُفظ ما تم');
        }
        return;
      }
      chapter.error = error.message || 'فشلت الترجمة';
      if (!keepOld) chapter.status = chapter.translatedText ? 'partial' : 'error';
      await finalizeChapter(chapter, { save: false }).catch(() => {});
      await Storage.putChapter(novelId, chapter).catch(() => {});
      if (token === state.loadToken) {
        renderChapter(chapter);
        showToast(`تعذرت الترجمة: ${chapter.error}`, 'error', 5000);
      }
    } finally {
      if (token === state.loadToken) {
        state.translating = false;
        state.translationAbort = null;
        state.translationChapter = null;
        renderChapterStatus(chapter);
      }
    }
  };

  run();
}

async function handleReaderAction(action) {
  const chapter = state.currentChapter;
  if (action === 'refresh') {
    await loadChapter(state.currentNumber, { force: true });
    return;
  }
  if (!chapter) return;
  if (action === 'cancel') {
    abortTranslation();
    renderChapterStatus(chapter);
    return;
  }
  if (action === 'translate') {
    startTranslation(chapter, state.loadToken);
    return;
  }
  if (action === 'retranslate') {
    startTranslation(chapter, state.loadToken, { reset: true });
  }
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
  const host = location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || location.port === '8080';
}

function localProxyUrl(target) {
  return `${location.origin}/proxy?url=${encodeURIComponent(target)}`;
}

function pushUnique(list, value) {
  if (value && !list.includes(value)) list.push(value);
}

function buildChapterTargets(target) {
  const mode = state.settings.fetchMode || 'auto';
  const targets = [];
  if (mode === 'direct') return [target];

  if (isLocalApp()) pushUnique(targets, localProxyUrl(target));

  const configured = proxyUrl(target, state.settings);
  if (configured) pushUnique(targets, configured);

  if (mode === 'auto') pushUnique(targets, target);
  return targets;
}

async function fetchRawText(url, timeout = 35000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'text/html,application/xhtml+xml,text/plain,*/*' },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    let text = await response.text();
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
      try {
        const data = JSON.parse(trimmed);
        if (typeof data.contents === 'string') text = data.contents;
        else if (typeof data.body === 'string') text = data.body;
      } catch {}
    }
    return text;
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('انتهت مهلة الجلب');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithRetry(url, attempts = 3) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await fetchRawText(url);
    } catch (error) {
      lastError = error;
      if (/^HTTP 4\d\d/.test(error.message)) break;
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, 450 * (attempt + 1)));
      }
    }
  }
  throw lastError || new Error('تعذر الجلب');
}

async function fetchChapterHtml(target) {
  const targets = buildChapterTargets(target);
  let lastError = null;

  for (const url of targets) {
    try {
      const text = await fetchTextWithRetry(url);
      if (text && text.length > 400) return text;
      lastError = new Error('استجابة قصيرة أو فارغة');
    } catch (error) {
      lastError = error;
    }
  }

  const detail = lastError?.message || 'تعذر جلب الصفحة';
  throw new Error(
    `${detail}. تأكد من الاتصال بالإنترنت، أو شغّل «node server.js» واجعل طريقة الجلب «تلقائي» أو «وسيط CORS فقط».`
  );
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

function extractChapter(html, number) {
  const doc = new DOMParser().parseFromString(html, 'text/html');

  let title = '';
  const titleSelectors = ['.chapter-title', '.chapter-name', '.entry-title', '#chapter-title', '#readerPageTitle .chapter', '#readerPageTitle', '#read-novel h3', '#read-novel > h3'];
  for (const selector of titleSelectors) {
    const element = doc.querySelector(selector);
    const text = element?.textContent?.replace(/\s+/g, ' ').trim();
    if (text && text.length > 1 && text.length < 220) {
      title = text;
      break;
    }
  }
  if (!title) {
    title = (doc.title || '')
      .split('|')[0]
      .replace(/\s*[-|—]\s*(FreeWebNovel|Free Web Novel|Empire ?Novel).*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  if (!title) {
    title = doc.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() || '';
  }

  doc.querySelectorAll('script,style,noscript,iframe,img,svg,video,audio,source,picture,figure,form,input,button,select,textarea,ins,canvas,map,object,embed,link,meta,nav,header,footer,aside').forEach((element) => element.remove());
  doc.querySelectorAll('[class*="advert"],[id*="advert"],[class*="ads"],[id*="ads"],[class*="banner"],[class*="cookie"],[class*="popup"],[class*="share"],[class*="social"],[class*="recommend"],[class*="related"],[class*="comment"],[id*="comment"],[class*="reader-page"],[class*="reader-ad"],[class*="chapter-end"],[class*="chapter-start"],[class*="float-container"],.skiptranslate').forEach((element) => element.remove());

  const preferred = [
    '#article',
    '#chr-content',
    '#read-novel',
    '.chapter-content',
    '.chapter-content-inner',
    '.chapter-body',
    '.read-content',
    '.read-content-body',
    '.txtwrap',
    '.entry-content',
    '.post-content',
    '[itemprop="articleBody"]',
  ];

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
    const selectors = [
      '#article',
      '#chr-content',
      '#read-novel',
      '#content',
      '.chapter-content',
      '.chapter-content-inner',
      '.chapter-body',
      '.read-content',
      '.read-content-body',
      '.txtwrap',
      '.entry-content',
      '.post-content',
      '[itemprop="articleBody"]',
      'article',
      'main',
    ];

    const candidates = new Set();
    for (const selector of selectors) {
      doc.querySelectorAll(selector).forEach((element) => candidates.add(element));
    }
    doc.querySelectorAll('[class*="chapter"],[class*="read"],[class*="content"],[class*="txt"],[id*="chapter"],[id*="read"],[id*="content"],[id*="txt"]').forEach((element) => {
      if (candidates.size < 120) candidates.add(element);
    });

    for (const element of candidates) {
      const text = elementText(element).trim();
      if (text.length < 250) continue;
      const linkText = Array.from(element.querySelectorAll('a')).reduce((sum, link) => sum + (link.textContent || '').length, 0);
      const density = Math.min(0.95, linkText / Math.max(1, text.length));
      let bonus = 1;
      const tag = element.tagName.toLowerCase();
      const idClass = `${element.id} ${element.className}`.toLowerCase();
      if (tag === 'article') bonus += 0.25;
      if (tag === 'main') bonus += 0.1;
      if (/chapter|article|read|txt|entry|post/.test(idClass)) bonus += 0.2;
      const score = text.length * (1 - density) * bonus;
      if (score > bestScore) {
        bestScore = score;
        best = element;
      }
    }

  }

  if (!best) {
    const bodyText = cleanChapterText(elementText(doc.body));
    return { title: title || `الفصل ${number}`, text: bodyText };
  }

  return {
    title: title || `الفصل ${number}`,
    text: cleanChapterText(elementText(best)),
  };
}

async function reapplyFilterAll() {
  const confirmed = window.confirm('سيُعاد تطبيق الفلترة الحالية على جميع الفصول المترجمة المحفوظة. متابعة؟');
  if (!confirmed) return;
  showLoading('جارٍ إعادة الفلترة على كل الفصول…');
  let count = 0;
  try {
    const novels = await Storage.listNovels();
    for (const novel of novels) {
      const chapters = await Storage.getChapters(novel.id);
      for (const chapter of chapters) {
        if (!chapter.translatedText) continue;
        await finalizeChapter(chapter, { save: false });
        await Storage.putChapter(novel.id, chapter);
        count += 1;
      }
    }
    if (state.currentChapter?.translatedText && state.currentNovel) {
      await finalizeChapter(state.currentChapter, { save: false });
      await Storage.putChapter(state.currentNovel.id, state.currentChapter);
      renderChapter(state.currentChapter);
    }
    showToast(`أُعيدت الفلترة على ${count} فصل`);
  } catch (error) {
    showToast(`تعذر إعادة الفلترة: ${error.message}`, 'error');
  } finally {
    hideLoading();
  }
}

async function exportBackup() {
  showLoading('جارٍ تجهيز النسخة الاحتياطية…');
  try {
    const payload = await Storage.exportAll(state.settings);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const date = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `mynovels-backup-${date}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    showToast('تم تصدير ملف JSON');
  } catch (error) {
    showToast(`تعذر التصدير: ${error.message}`, 'error');
  } finally {
    hideLoading();
  }
}

async function importBackup(file) {
  if (!file) return;
  showLoading('جارٍ استيراد النسخة الاحتياطية…');
  try {
    const text = await file.text();
    const payload = JSON.parse(text);
    const stats = await Storage.importAll(payload);
    if (payload.settings && typeof payload.settings === 'object') {
      state.settings = { ...defaults, ...payload.settings };
      saveSettings();
      applyReadingSettings();
      syncSettingsUI();
    }
    state.currentNovel = null;
    state.currentNumber = null;
    state.currentChapter = null;
    showLibraryView();
    await refreshLibrary();
    showToast(`تم استيراد ${stats.novels} رواية و${stats.chapters} فصل`);
  } catch (error) {
    showToast(`تعذر الاستيراد: ${error.message}`, 'error', 5000);
  } finally {
    hideLoading();
    const input = $('#importFile');
    if (input) input.value = '';
  }
}

async function clearAllData() {
  const confirmed = window.confirm('مسح كل الروايات والفصول المحفوظة من هذا الجهاز؟ لا يمكن التراجع.');
  if (!confirmed) return;
  showLoading('جارٍ مسح البيانات…');
  try {
    await Storage.clearAll();
    state.currentNovel = null;
    state.currentNumber = null;
    state.currentChapter = null;
    showLibraryView();
    await refreshLibrary();
    showToast('تم مسح البيانات');
  } catch (error) {
    showToast(`تعذر المسح: ${error.message}`, 'error');
  } finally {
    hideLoading();
  }
}

function syncSettingsUI() {
  const map = {
    settingAutoTranslate: 'autoTranslate',
    settingFilterEnabled: 'filterEnabled',
    settingSingular: 'singular',
    settingPlural: 'plural',
    settingAbstract: 'abstract',
    settingFetchMode: 'fetchMode',
    settingProxy: 'proxyTemplate',
    settingProvider: 'translationProvider',
    settingLibre: 'libreEndpoint',
    settingLibreKey: 'libreApiKey',
  };
  for (const [id, key] of Object.entries(map)) {
    const element = $(`#${id}`);
    if (!element) continue;
    if (element.type === 'checkbox') element.checked = Boolean(state.settings[key]);
    else element.value = state.settings[key] ?? '';
  }
  syncThemeButtons();
  syncReaderToolLabels();
}

function openSettings() {
  const sheet = $('#settingsSheet');
  if (!sheet) return;
  syncSettingsUI();
  sheet.classList.remove('hidden');
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => sheet.classList.add('open'));
  $('[data-close-sheet]', sheet)?.focus?.();
}

function closeSettings() {
  const sheet = $('#settingsSheet');
  if (!sheet) return;
  sheet.classList.remove('open');
  document.body.classList.remove('sheet-open');
  setTimeout(() => {
    if (!sheet.classList.contains('open')) sheet.classList.add('hidden');
  }, 220);
}

function bindSettings() {
  const auto = $('#settingAutoTranslate');
  const filter = $('#settingFilterEnabled');
  const singular = $('#settingSingular');
  const plural = $('#settingPlural');
  const abstract = $('#settingAbstract');
  const fetchMode = $('#settingFetchMode');
  const proxy = $('#settingProxy');
  const provider = $('#settingProvider');
  const libre = $('#settingLibre');
  const libreKey = $('#settingLibreKey');
  const size = $('#settingFontSize');
  const line = $('#settingLineHeight');

  auto?.addEventListener('change', () => {
    state.settings.autoTranslate = auto.checked;
    saveSettings();
  });
  filter?.addEventListener('change', async () => {
    state.settings.filterEnabled = filter.checked;
    saveSettings();
    if (state.currentChapter?.translatedText) {
      await finalizeChapter(state.currentChapter);
      renderChapter(state.currentChapter);
    }
  });
  const updateReplacements = async () => {
    state.settings.singular = singular?.value || DEFAULT_REPLACEMENTS.singular;
    state.settings.plural = plural?.value || DEFAULT_REPLACEMENTS.plural;
    state.settings.abstract = abstract?.value || DEFAULT_REPLACEMENTS.abstract;
    saveSettings();
    if (state.currentChapter?.translatedText) {
      await finalizeChapter(state.currentChapter);
      renderChapter(state.currentChapter);
    }
  };
  singular?.addEventListener('change', updateReplacements);
  plural?.addEventListener('change', updateReplacements);
  abstract?.addEventListener('change', updateReplacements);

  fetchMode?.addEventListener('change', () => {
    state.settings.fetchMode = fetchMode.value;
    saveSettings();
  });
  proxy?.addEventListener('change', () => {
    state.settings.proxyTemplate = proxy.value.trim() || DEFAULT_PROXY;
    saveSettings();
  });
  provider?.addEventListener('change', () => {
    state.settings.translationProvider = provider.value;
    saveSettings();
  });
  libre?.addEventListener('change', () => {
    state.settings.libreEndpoint = libre.value.trim();
    saveSettings();
  });
  libreKey?.addEventListener('change', () => {
    state.settings.libreApiKey = libreKey.value.trim();
    saveSettings();
  });

  size?.addEventListener('input', () => {
    state.settings.fontSize = Number(size.value);
    saveSettings();
    applyReadingSettings();
  });
  line?.addEventListener('input', () => {
    state.settings.lineHeight = Number(line.value);
    saveSettings();
    applyReadingSettings();
  });

  for (const button of document.querySelectorAll('[data-theme-set]')) {
    button.addEventListener('click', () => {
      state.settings.theme = button.dataset.themeSet;
      saveSettings();
      applyReadingSettings();
    });
  }
}

function bindEvents() {
  $('#themeToggle')?.addEventListener('click', toggleTheme);
  $('#readerThemeToggle')?.addEventListener('click', toggleTheme);
  $('#openSettingsBtn')?.addEventListener('click', openSettings);
  $('#readerSettingsBtn')?.addEventListener('click', openSettings);
  $('#closeSettingsBtn')?.addEventListener('click', closeSettings);
  document.querySelectorAll('[data-close-sheet]').forEach((element) => {
    element.addEventListener('click', closeSettings);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#settingsSheet')?.classList.contains('hidden')) closeSettings();
  });

  $('#backToLibrary')?.addEventListener('click', () => {
    state.loadToken += 1;
    abortTranslation();
    state.currentNovel = null;
    state.currentChapter = null;
    state.currentNumber = null;
    showLibraryView();
    refreshLibrary();
  });

  $('#prevChapter')?.addEventListener('click', () => {
    if (!state.currentNumber || state.currentNumber <= 1) return;
    loadChapter(state.currentNumber - 1, { scroll: true });
  });
  $('#nextChapter')?.addEventListener('click', () => {
    if (!state.currentNumber) return;
    loadChapter(state.currentNumber + 1, { scroll: true });
  });
  const jump = () => {
    const value = Number($('#jumpInput')?.value);
    if (!Number.isFinite(value) || value < 1) {
      showToast('أدخل رقم فصل صحيحاً', 'error');
      return;
    }
    if (value === state.currentNumber) return;
    loadChapter(value, { scroll: true });
  };
  $('#jumpBtn')?.addEventListener('click', jump);
  $('#jumpInput')?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') jump();
  });

  $('#fontDown')?.addEventListener('click', () => changeFont(-1));
  $('#fontUp')?.addEventListener('click', () => changeFont(1));
  $('#lineDown')?.addEventListener('click', () => changeLineHeight(-0.1));
  $('#lineUp')?.addEventListener('click', () => changeLineHeight(0.1));

  $('#chapterStatus')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    handleReaderAction(button.dataset.action);
  });

  $('#addNovelForm')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const nameInput = $('#novelName');
    const urlInput = $('#novelFirstUrl');
    const errorBox = $('#addFormError');
    const submit = $('#addNovelBtn');
    const name = nameInput?.value.trim();
    const url = normalizeNovelUrl(urlInput?.value);

    if (errorBox) errorBox.hidden = true;
    if (!name || !url) {
      if (errorBox) {
        errorBox.textContent = 'أدخل اسم الرواية ورابط الفصل الأول.';
        errorBox.hidden = false;
      }
      return;
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      if (errorBox) {
        errorBox.textContent = 'الرابط غير صالح.';
        errorBox.hidden = false;
      }
      return;
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      if (errorBox) {
        errorBox.textContent = 'استخدم رابطاً يبدأ بـ http أو https، أو رابطاً مثل www.example.com/novel/1.';
        errorBox.hidden = false;
      }
      return;
    }
    const info = lastNumberInfo(url);
    if (!info) {
      if (errorBox) {
        errorBox.textContent = 'لم يُعثر على رقم الفصل في الرابط. مثال صحيح: .../chapter-1';
        errorBox.hidden = false;
      }
      return;
    }

    try {
      if (submit) submit.disabled = true;
      const novel = {
        id: makeId(),
        name,
        firstUrl: url,
        firstNumber: info.value,
        lastReadNumber: info.value,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await Storage.putNovel(novel);
      if (nameInput) nameInput.value = '';
      if (urlInput) urlInput.value = '';
      state.currentNovel = novel;
      showReaderView();
      await loadChapter(info.value, { scroll: true });
      refreshLibrary();
    } catch (error) {
      if (errorBox) {
        errorBox.textContent = `تعذر حفظ الرواية: ${error.message}`;
        errorBox.hidden = false;
      }
    } finally {
      if (submit) submit.disabled = false;
    }
  });

  $('#exportBtn')?.addEventListener('click', exportBackup);
  $('#importBtn')?.addEventListener('click', () => $('#importFile')?.click());
  $('#importFile')?.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) importBackup(file);
  });
  $('#reapplyFilterBtn')?.addEventListener('click', reapplyFilterAll);
  $('#clearDataBtn')?.addEventListener('click', clearAllData);

  let lastScroll = 0;
  window.addEventListener('scroll', () => {
    if ($('#readerView')?.classList.contains('hidden')) return;
    const top = $('#readerTop');
    if (!top) return;
    const current = window.scrollY;
    if (current > 120 && current > lastScroll + 10) top.classList.add('hidden-top');
    else if (current < lastScroll - 10 || current < 60) top.classList.remove('hidden-top');
    lastScroll = current;
  }, { passive: true });

  window.addEventListener('online', () => {
    showToast('عاد الاتصال. الفصول المحفوظة تعمل دائماً دون إنترنت.');
    if (state.currentChapter && !state.currentChapter.translatedText && state.settings.autoTranslate) {
      startTranslation(state.currentChapter, state.loadToken);
    }
  });
  window.addEventListener('offline', () => {
    showToast('أنت غير متصل. تُعرض الفصول المحفوظة بالعربية كما هي.');
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (location.protocol === 'file:') return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

async function init() {
  applyReadingSettings();
  bindSettings();
  bindEvents();
  registerServiceWorker();
  syncSettingsUI();
  try {
    await Storage.init();
  } catch (error) {
    showToast(`تعذر تهيئة التخزين: ${error.message}`, 'error', 7000);
    return;
  }
  await refreshLibrary();
}

init();
