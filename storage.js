const DB_NAME = 'mynovels-db';
const DB_VERSION = 1;
const NOVELS = 'novels';
const CHAPTERS = 'chapters';

let dbPromise = null;

function openDB() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB غير مدعوم في هذا المتصفح'));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(NOVELS)) {
          db.createObjectStore(NOVELS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(CHAPTERS)) {
          const store = db.createObjectStore(CHAPTERS, { keyPath: 'key' });
          store.createIndex('novelId', 'novelId', { unique: false });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('قاعدة البيانات مفتوحة في نافذة أخرى'));
    });
  }
  return dbPromise;
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getAll(storeName) {
  const db = await openDB();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return requestToPromise(store.getAll());
}

async function getOne(storeName, key) {
  const db = await openDB();
  const store = db.transaction(storeName, 'readonly').objectStore(storeName);
  return requestToPromise(store.get(key));
}

async function putOne(storeName, value) {
  const db = await openDB();
  const store = db.transaction(storeName, 'readwrite').objectStore(storeName);
  await requestToPromise(store.put(value));
  return value;
}

async function deleteOne(storeName, key) {
  const db = await openDB();
  const store = db.transaction(storeName, 'readwrite').objectStore(storeName);
  await requestToPromise(store.delete(key));
}

export function makeId(prefix = 'n') {
  if (crypto.randomUUID) return `${prefix}_${crypto.randomUUID()}`;
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export const Storage = {
  async init() {
    await openDB();
  },

  async listNovels() {
    const novels = await getAll(NOVELS);
    return novels.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  async getNovel(id) {
    return getOne(NOVELS, id);
  },

  async putNovel(novel) {
    return putOne(NOVELS, { ...novel, updatedAt: Date.now() });
  },

  async countChapters(novelId) {
    const db = await openDB();
    const index = db.transaction(CHAPTERS, 'readonly').objectStore(CHAPTERS).index('novelId');
    return requestToPromise(index.count(novelId));
  },

  async getChapter(novelId, number) {
    return getOne(CHAPTERS, `${novelId}:${number}`);
  },

  async getChapters(novelId) {
    const db = await openDB();
    const index = db.transaction(CHAPTERS, 'readonly').objectStore(CHAPTERS).index('novelId');
    const chapters = await requestToPromise(index.getAll(novelId));
    return chapters.sort((a, b) => a.number - b.number);
  },

  async putChapter(novelId, chapter) {
    const record = {
      ...chapter,
      novelId,
      number: Number(chapter.number),
      key: `${novelId}:${chapter.number}`,
      updatedAt: Date.now(),
    };
    return putOne(CHAPTERS, record);
  },

  async deleteNovel(novelId) {
    const chapters = await this.getChapters(novelId);
    const db = await openDB();
    const transaction = db.transaction([NOVELS, CHAPTERS], 'readwrite');
    transaction.objectStore(NOVELS).delete(novelId);
    const chapterStore = transaction.objectStore(CHAPTERS);
    for (const chapter of chapters) chapterStore.delete(chapter.key);
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  },

  async deleteChapter(novelId, number) {
    await deleteOne(CHAPTERS, `${novelId}:${number}`);
  },

  async clearAll() {
    const db = await openDB();
    const transaction = db.transaction([NOVELS, CHAPTERS], 'readwrite');
    transaction.objectStore(NOVELS).clear();
    transaction.objectStore(CHAPTERS).clear();
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
  },

  async exportAll(settings) {
    const novels = await this.listNovels();
    const payload = {
      app: 'Mynovels',
      format: 1,
      exportedAt: new Date().toISOString(),
      settings: settings || null,
      novels: [],
    };
    for (const novel of novels) {
      const chapters = await this.getChapters(novel.id);
      payload.novels.push({
        id: novel.id,
        name: novel.name,
        firstUrl: novel.firstUrl,
        firstNumber: novel.firstNumber,
        lastReadNumber: novel.lastReadNumber,
        createdAt: novel.createdAt,
        updatedAt: novel.updatedAt,
        chapters: chapters.map((chapter) => ({
          number: chapter.number,
          url: chapter.url,
          title: chapter.title,
          originalText: chapter.originalText,
          translatedText: chapter.translatedText,
          finalText: chapter.finalText,
          status: chapter.status,
          translationProvider: chapter.translationProvider,
          filterCount: chapter.filterCount,
          fetchedAt: chapter.fetchedAt,
          translatedAt: chapter.translatedAt,
          filteredAt: chapter.filteredAt,
          updatedAt: chapter.updatedAt,
        })),
      });
    }
    return payload;
  },

  async importAll(payload) {
    if (!payload || !Array.isArray(payload.novels)) {
      throw new Error('ملف JSON غير صالح');
    }

    const existingNovels = await this.listNovels();
    const stats = { novels: 0, chapters: 0 };

    for (const incoming of payload.novels) {
      if (!incoming || typeof incoming.firstUrl !== 'string' || !incoming.firstUrl) continue;

      let novel = incoming.id ? await this.getNovel(incoming.id) : null;
      if (!novel) novel = existingNovels.find((item) => item.firstUrl === incoming.firstUrl) || null;
      if (!novel) {
        novel = {
          id: incoming.id || makeId(),
          name: incoming.name || 'رواية',
          firstUrl: incoming.firstUrl,
          firstNumber: Number(incoming.firstNumber) || 1,
          lastReadNumber: Number(incoming.lastReadNumber) || Number(incoming.firstNumber) || 1,
          createdAt: incoming.createdAt || Date.now(),
          updatedAt: Date.now(),
        };
        await this.putNovel(novel);
        stats.novels += 1;
      } else if (incoming.name && incoming.name !== novel.name) {
        novel.name = incoming.name;
        await this.putNovel(novel);
      }

      const chapterList = Array.isArray(incoming.chapters)
        ? incoming.chapters
        : incoming.chapters && typeof incoming.chapters === 'object'
          ? Object.values(incoming.chapters)
          : [];

      for (const raw of chapterList) {
        const number = Number(raw && raw.number);
        if (!Number.isFinite(number)) continue;
        const key = `${novel.id}:${number}`;
        const localRecord = await getOne(CHAPTERS, key);
        const incomingTime = Math.max(
          Date.parse(raw.translatedAt || '') || 0,
          Date.parse(raw.finalizedAt || '') || 0,
          Date.parse(raw.fetchedAt || '') || 0,
          Date.parse(raw.updatedAt || '') || 0
        );
        const localTime = Math.max(
          Date.parse(localRecord?.translatedAt || '') || 0,
          Date.parse(localRecord?.finalizedAt || '') || 0,
          Date.parse(localRecord?.fetchedAt || '') || 0,
          Date.parse(localRecord?.updatedAt || '') || 0
        );
        const localHasArabic = Boolean(localRecord?.translatedText || localRecord?.finalText);
        const incomingHasArabic = Boolean(raw.translatedText || raw.finalText);
        const shouldWrite = !localRecord || (incomingTime >= localTime && (incomingHasArabic || !localHasArabic));

        if (shouldWrite) {
          await putOne(CHAPTERS, {
            ...raw,
            novelId: novel.id,
            number,
            key,
            updatedAt: Date.now(),
          });
          stats.chapters += 1;
        }
      }
    }

    return stats;
  },
};
