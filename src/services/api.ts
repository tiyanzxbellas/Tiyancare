import {
  HomeData,
  CategoryItem,
  GenreItem,
  MediaListItem,
  DetailData,
  ExtractResponse,
  JobsResponse,
  JobItem,
  HentaiDirectoryItem,
  JavDirectoryItem,
  JavRecentItem,
  UpcomingScheduleItem,
} from '../types/api';

import homeFeedData from '../data/home_feed.json';
import javRecentData from '../data/jav_recent.json';
import upcomingScheduleData from '../data/upcoming_schedule.json';
import allGenresData from '../data/all_genres.json';
import allProducersData from '../data/all_producers.json';

const DEFAULT_API_BASE =
  import.meta.env.VITE_API_BASE_URL || 'https://name-neko-api.vercel.app';
const API_STORAGE_KEY = 'neko_api_base_url';

/**
 * Upstream scraper status.
 *
 * The live NekoPoi scraper (`name-neko-api.vercel.app`) currently answers every
 * endpoint with `{ success: true, data: null }` or `data: []`. Instead of
 * rendering blank pages, every browse endpoint below falls back to the bundled
 * A-Z archive that ships with the app. Remote data always wins when it actually
 * contains items.
 *
 * Performance notes:
 *  - `home_feed.json` (60 newest series) is the only archive payload bundled in
 *    the initial JS, so the first paint stays light.
 *  - The full 1.042-series / 1.898-JAV catalogues are loaded with dynamic
 *    imports only when a page actually needs them.
 */

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(API_STORAGE_KEY);
    if (saved && saved.trim()) {
      return saved.trim().replace(/\/+$/, '');
    }
  }
  return DEFAULT_API_BASE;
}

export function setApiBaseUrl(url: string): void {
  if (typeof window !== 'undefined') {
    if (!url || url.trim() === DEFAULT_API_BASE) {
      localStorage.removeItem(API_STORAGE_KEY);
    } else {
      localStorage.setItem(API_STORAGE_KEY, url.trim().replace(/\/+$/, ''));
    }
  }
}

export function resetApiBaseUrl(): void {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(API_STORAGE_KEY);
  }
}

// ---------------------------------------------------------------------------
// Bundled archive helpers
// ---------------------------------------------------------------------------

const HOME_FEED = homeFeedData as HentaiDirectoryItem[];
const JAV_RECENT = javRecentData as JavRecentItem[];
const UPCOMING_ARCHIVE = upcomingScheduleData as UpcomingScheduleItem[];

const JAV_RECENT_BY_LINK = new Map(JAV_RECENT.map((item) => [normalizeUrl(item.link), item]));

let hentaiArchivePromise: Promise<HentaiDirectoryItem[]> | null = null;
let javArchivePromise: Promise<JavDirectoryItem[]> | null = null;

/** Lazily loads the full 1.042-series catalogue (separate JS chunk). */
function loadHentaiArchive(): Promise<HentaiDirectoryItem[]> {
  if (!hentaiArchivePromise) {
    hentaiArchivePromise = import('../data/hentai_directory.json').then(
      (module) => module.default as HentaiDirectoryItem[]
    );
  }
  return hentaiArchivePromise;
}

/** Lazily loads the full 1.898-title JAV catalogue (separate JS chunk). */
function loadJavArchive(): Promise<JavDirectoryItem[]> {
  if (!javArchivePromise) {
    javArchivePromise = import('../data/jav_directory.json').then(
      (module) => module.default as JavDirectoryItem[]
    );
  }
  return javArchivePromise;
}

/** Warms the lazy archive chunks once the app is idle. */
export function prefetchArchive(): void {
  const run = () => {
    loadHentaiArchive().catch(() => {});
    loadJavArchive().catch(() => {});
  };
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    (window as unknown as { requestIdleCallback: (cb: () => void) => void }).requestIdleCallback(run);
  } else {
    setTimeout(run, 1200);
  }
}

/** The five main categories, used when `/api/category` returns nothing. */
const LOCAL_CATEGORIES: CategoryItem[] = [
  { name: 'Hentai Series', link: 'https://nekopoi.care/category/hentai/' },
  { name: '2D Animation', link: 'https://nekopoi.care/category/2d-animation/' },
  { name: '3D Hentai', link: 'https://nekopoi.care/category/3d-hentai/' },
  { name: 'JAV HD', link: 'https://nekopoi.care/category/jav/' },
  { name: 'JAV Cosplay', link: 'https://nekopoi.care/category/jav-cosplay/' },
];

function isNonEmptyList<T>(value: T[] | null | undefined): value is T[] {
  return Array.isArray(value) && value.length > 0;
}

/** Resolves with `null` instead of waiting forever on a dead upstream. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
  });
}

/** Extracts `YYYY/MM` from upload paths so the archive can be sorted newest-first. */
function archiveMonthScore(item: HentaiDirectoryItem): number {
  const match = item.image?.match(/\/uploads\/(\d{4})\/(\d{2})\//);
  if (!match) return 0;
  return Number(match[1]) * 100 + Number(match[2]);
}

const HOME_FEED_BY_NEWEST = [...HOME_FEED].sort(
  (a, b) => archiveMonthScore(b) - archiveMonthScore(a)
);

/** Builds a human-readable synopsis/info string the UI parsers already understand. */
function archiveDescription(item: HentaiDirectoryItem): string {
  const parts: string[] = [];
  if (item.japaneseTitle) parts.push(`Nama Jepang: ${item.japaneseTitle}`);
  if (item.producer) parts.push(`Produser: ${item.producer}`);
  parts.push(`Tipe: ${item.type || 'Hentai'}`);
  if (item.status) parts.push(`Status: ${item.status}`);
  if (item.genres && item.genres.length > 0) parts.push(`Genre: ${item.genres.join(', ')}`);
  if (item.duration) parts.push(`Durasi: ${item.duration}`);
  if (item.score) parts.push(`Skor: ${item.score}`);
  return parts.join(' ');
}

function toMediaListItem(item: HentaiDirectoryItem): MediaListItem {
  return {
    title: item.title,
    link: item.link,
    image: item.image,
    genres: item.genres,
    description: archiveDescription(item),
  };
}

function javToMediaListItem(item: JavDirectoryItem): MediaListItem {
  const recent = JAV_RECENT_BY_LINK.get(normalizeUrl(item.link));
  return {
    title: item.title,
    link: item.link,
    image: recent?.image || '',
    description: 'Tipe: JAV / Cosplay',
  };
}

function normalizeUrl(url: string | null | undefined): string {
  return (url || '').trim().replace(/\/+$/, '').toLowerCase();
}

function titleFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const queryTitle = parsed.searchParams.get('s');
    if (queryTitle) return queryTitle;
    const segments = parsed.pathname.split('/').filter(Boolean);
    const slug = segments[segments.length - 1] || '';
    if (!slug) return 'Konten NekoStream';
    return slug
      .replace(/-/g, ' ')
      .replace(/\b\w/g, (char) => char.toUpperCase());
  } catch {
    return 'Konten NekoStream';
  }
}

function findArchiveEntry(
  archive: HentaiDirectoryItem[],
  url: string
): HentaiDirectoryItem | null {
  const target = normalizeUrl(url);
  if (!target) return null;

  const exact = archive.find((item) => normalizeUrl(item.link) === target);
  if (exact) return exact;

  try {
    const parsed = new URL(url);
    const queryTitle = parsed.searchParams.get('s');
    if (queryTitle) {
      const needle = queryTitle.toLowerCase().trim();
      return (
        archive.find((item) => item.title.toLowerCase() === needle) ||
        archive.find((item) => item.title.toLowerCase().includes(needle)) ||
        null
      );
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    const slug = segments[segments.length - 1]?.toLowerCase();
    if (!slug) return null;
    return archive.find((item) => normalizeUrl(item.link).endsWith(`/${slug}`)) || null;
  } catch {
    return null;
  }
}

async function buildLocalDetail(url: string): Promise<DetailData> {
  // Fast path: recent JAV covers/titles are already in the initial bundle.
  const recentJav = JAV_RECENT.find((item) => normalizeUrl(item.link) === normalizeUrl(url));
  if (recentJav) {
    return {
      title: recentJav.title,
      url: recentJav.link,
      image: recentJav.image,
      details: { Tipe: 'JAV / Cosplay' },
      synopsis: recentJav.title,
      episodes: [],
      streamLinks: [],
      downloadLinks: [],
      source: 'archive',
    };
  }

  const archive = await loadHentaiArchive();
  const entry = findArchiveEntry(archive, url);

  if (entry) {
    const details: Record<string, string> = {
      Tipe: entry.type || 'Hentai',
    };
    if (entry.status) details.Status = entry.status;
    if (entry.producer) details.Produser = entry.producer;
    if (entry.duration) details.Durasi = entry.duration;
    if (entry.score) details.Skor = entry.score;
    if (entry.japaneseTitle) details['Nama Jepang'] = entry.japaneseTitle;
    if (entry.genres && entry.genres.length > 0) details.Genre = entry.genres.join(', ');

    const synopsis = [
      entry.japaneseTitle ? `${entry.title} (${entry.japaneseTitle}).` : `${entry.title}.`,
      entry.producer ? `Diproduksi oleh ${entry.producer}.` : '',
      entry.genres && entry.genres.length > 0 ? `Genre: ${entry.genres.join(', ')}.` : '',
      entry.duration ? `Durasi ${entry.duration}.` : '',
      entry.status ? `Status: ${entry.status}.` : '',
      entry.score ? `Skor ${entry.score}.` : '',
    ]
      .filter(Boolean)
      .join(' ');

    return {
      title: entry.title,
      url: entry.link,
      image: entry.image,
      details,
      synopsis,
      episodes: [],
      streamLinks: [],
      downloadLinks: [],
      source: 'archive',
    };
  }

  return {
    title: titleFromUrl(url),
    url,
    image: '',
    details: {},
    synopsis: null,
    episodes: [],
    streamLinks: [],
    downloadLinks: [],
    source: 'archive',
  };
}

/** Takes `count` items starting at `offset`, wrapping around when the archive ends. */
function takeWrapped<T>(list: T[], offset: number, count: number): T[] {
  if (list.length === 0) return [];
  const start = ((offset % list.length) + list.length) % list.length;
  const slice = list.slice(start, start + count);
  if (slice.length < count) {
    slice.push(...list.slice(0, count - slice.length));
  }
  return slice;
}

function buildLocalHome(page: number): HomeData {
  const safePage = Math.max(1, Math.floor(page) || 1);
  const perPage = 12;
  const offset = (safePage - 1) * perPage;

  const recentHentai = takeWrapped(HOME_FEED_BY_NEWEST, offset, perPage).map((item) => ({
    title: item.title,
    link: item.link,
    image: item.image,
    description: archiveDescription(item),
  }));

  const rated = HOME_FEED_BY_NEWEST.filter((item) => Number(item.score) >= 7);
  const recommendedPool = (rated.length >= 6 ? rated : HOME_FEED_BY_NEWEST).slice(0, 8);
  const recommended = recommendedPool.map((item) => ({
    title: item.title,
    link: item.link,
    image: item.image,
    description: archiveDescription(item),
  }));

  const episodeStart = offset + perPage;
  const recentEpisodes = takeWrapped(HOME_FEED_BY_NEWEST, episodeStart, 10).map((item) => ({
    title: item.title,
    link: item.link,
    image: item.image,
    date: item.status || undefined,
  }));

  const javOffset = offset * 3;
  const recentJav = takeWrapped(JAV_RECENT, javOffset, perPage).map((item) => ({
    title: item.title,
    link: item.link,
    image: item.image,
    date: item.date || 'JAV / Cosplay',
  }));

  return {
    currentPage: safePage,
    recommended,
    recentHentai,
    recentEpisodes,
    recentJav,
    source: 'archive',
  };
}

async function buildLocalCategory(categoryUrl: string, limit = 60): Promise<MediaListItem[]> {
  const take = Math.max(1, limit || 60);
  const slug = (categoryUrl || '').toLowerCase();

  if (slug.includes('jav')) {
    const archive = await loadJavArchive();
    let pool: JavDirectoryItem[] = [
      ...JAV_RECENT.map((item) => ({ title: item.title, link: item.link })),
      ...archive.filter((item) => !JAV_RECENT_BY_LINK.has(normalizeUrl(item.link))),
    ];
    if (slug.includes('cosplay')) {
      pool = pool.filter((item) => /cosplay/i.test(item.title));
    }
    return pool.slice(0, take).map(javToMediaListItem);
  }

  const archive = await loadHentaiArchive();
  const byNewest = [...archive].sort((a, b) => archiveMonthScore(b) - archiveMonthScore(a));

  let pool = byNewest;
  if (slug.includes('2d')) {
    pool = pool.filter(
      (item) =>
        (item.genres || []).some((genre) => /2d/i.test(genre)) ||
        /2d/i.test(item.type || '')
    );
  } else if (slug.includes('3d')) {
    pool = pool.filter(
      (item) =>
        (item.genres || []).some((genre) => /3d/i.test(genre)) ||
        /3d/i.test(item.type || '')
    );
  }

  if (pool.length === 0) pool = byNewest;
  return pool.slice(0, take).map(toMediaListItem);
}

let cachedCategories: CategoryItem[] | null = null;

async function request<T>(endpoint: string, options?: RequestInit): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const fullUrl = `${baseUrl}${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6000);

  try {
    const res = await fetch(fullUrl, {
      headers: {
        Accept: 'application/json',
        ...(options?.headers || {}),
      },
      ...options,
      signal: controller.signal,
    });

    if (!res.ok) {
      let errMsg = `Request failed: ${res.status} ${res.statusText}`;
      try {
        const errData = await res.json();
        if (errData?.message) errMsg = errData.message;
        else if (errData?.error) errMsg = errData.error;
      } catch {
        // ignore
      }
      throw new Error(errMsg);
    }

    const json = await res.json();
    if (json && json.success === false) {
      throw new Error(json.message || json.error || 'API returned failure status');
    }

    return json.data !== undefined ? json.data : (json as unknown as T);
  } finally {
    clearTimeout(timeoutId);
  }
}

export const api = {
  // Core Scraper Endpoints
  getHome: async (page = 1): Promise<HomeData> => {
    const localHome = buildLocalHome(page);
    const remote = await withTimeout(request<HomeData | null>(`/api/home?page=${page}`), 2200);

    if (!remote || typeof remote !== 'object') return localHome;

    const hasLiveContent =
      isNonEmptyList(remote.recentHentai) ||
      isNonEmptyList(remote.recentEpisodes) ||
      isNonEmptyList(remote.recentJav) ||
      isNonEmptyList(remote.recommended);

    if (!hasLiveContent) return localHome;

    return {
      currentPage: remote.currentPage || page,
      recommended: isNonEmptyList(remote.recommended) ? remote.recommended : localHome.recommended,
      recentHentai: isNonEmptyList(remote.recentHentai) ? remote.recentHentai : localHome.recentHentai,
      recentEpisodes: isNonEmptyList(remote.recentEpisodes)
        ? remote.recentEpisodes
        : localHome.recentEpisodes,
      recentJav: isNonEmptyList(remote.recentJav) ? remote.recentJav : localHome.recentJav,
      source: 'live',
    };
  },

  getCategories: async (): Promise<CategoryItem[]> => {
    if (cachedCategories) return cachedCategories;
    const data = await withTimeout(request<CategoryItem[] | null>('/api/category'), 2200);
    if (isNonEmptyList(data)) {
      cachedCategories = data;
      return data;
    }
    cachedCategories = LOCAL_CATEGORIES;
    return LOCAL_CATEGORIES;
  },

  // Returns all 118+ Complete Genres & Tags
  getGenres: async (): Promise<GenreItem[]> => {
    return allGenresData as GenreItem[];
  },

  // Returns all 199+ Studios / Producers
  getProducers: async (): Promise<string[]> => {
    return allProducersData as string[];
  },

  getByCategory: async (categoryUrl: string, limit = 60): Promise<MediaListItem[]> => {
    const encodedUrl = encodeURIComponent(categoryUrl);
    const data = await withTimeout(
      request<MediaListItem[] | null>(`/api/bycategory?url=${encodedUrl}&limit=${limit}`),
      2500
    );
    if (isNonEmptyList(data)) return data;
    return buildLocalCategory(categoryUrl, limit);
  },

  // Complete Genre Query: Queries ALL 1,042+ anime series from archive + merges live API
  getByGenre: async (genreNameOrUrl: string, limit?: number): Promise<MediaListItem[]> => {
    // Extract normalized genre name
    let cleanGenre = genreNameOrUrl.trim();
    if (cleanGenre.includes('http') || cleanGenre.includes('/')) {
      const parts = cleanGenre.split('/').filter(Boolean);
      cleanGenre = parts[parts.length - 1].replace(/-/g, ' ');
    }
    const lowerQ = cleanGenre.toLowerCase();

    // 1. Query full A-Z archive
    const archive = await loadHentaiArchive();
    const directoryItems = archive.filter((item) => {
      if (!item.genres || item.genres.length === 0) return false;
      return item.genres.some((g) => {
        const gl = g.toLowerCase().trim();
        return (
          gl === lowerQ ||
          gl.includes(lowerQ) ||
          lowerQ.includes(gl) ||
          (lowerQ === 'uncensored' && (gl.includes('uncensor') || gl.includes('tanpa sensor') || item.title.toLowerCase().includes('uncensor'))) ||
          (lowerQ === 'schoolgirl' && (gl.includes('school') || gl.includes('school girl'))) ||
          (lowerQ === 'netorare' && (gl.includes('ntr') || gl.includes('netorare')))
        );
      });
    });

    const archiveMapped: MediaListItem[] = directoryItems.map(toMediaListItem);

    // 2. Fetch live remote API to catch any new releases
    const remoteUrl = genreNameOrUrl.startsWith('http')
      ? genreNameOrUrl
      : `https://nekopoi.care/genres/${encodeURIComponent(cleanGenre.toLowerCase().replace(/\s+/g, '-'))}/`;

    const liveItems = await withTimeout(
      request<MediaListItem[] | null>(
        `/api/bygenre?url=${encodeURIComponent(remoteUrl)}&limit=60`
      ),
      2500
    );

    if (isNonEmptyList(liveItems)) {
      const existingLinks = new Set(archiveMapped.map((i) => i.link));
      const newItems = liveItems.filter((i) => !existingLinks.has(i.link));
      return [...newItems, ...archiveMapped];
    }

    return archiveMapped;
  },

  // Complete Producer / Studio Query: Queries ALL 1,042+ anime series by studio
  getByProducer: async (producerName: string): Promise<MediaListItem[]> => {
    const lowerP = producerName.toLowerCase().trim();
    const archive = await loadHentaiArchive();

    const directoryItems = archive.filter((item) => {
      if (!item.producer) return false;
      return item.producer.toLowerCase().includes(lowerP);
    });

    return directoryItems.map(toMediaListItem);
  },

  search: async (query: string, limit = 60): Promise<MediaListItem[]> => {
    const q = query.trim().toLowerCase();

    // 1. Search in full A-Z archive (series + JAV titles)
    const [hentaiArchive, javArchive] = await Promise.all([
      loadHentaiArchive(),
      loadJavArchive(),
    ]);

    const archiveMatches = hentaiArchive.filter((item) => {
      return (
        item.title.toLowerCase().includes(q) ||
        item.japaneseTitle?.toLowerCase().includes(q) ||
        item.producer?.toLowerCase().includes(q) ||
        item.genres?.some((g) => g.toLowerCase().includes(q))
      );
    });

    const javMatches = javArchive.filter((item) => item.title.toLowerCase().includes(q));

    const archiveMapped: MediaListItem[] = [
      ...archiveMatches.map(toMediaListItem),
      ...javMatches.map(javToMediaListItem),
    ];

    // 2. Also search in remote API
    const remoteItems = await withTimeout(
      request<MediaListItem[] | null>(
        `/api/search?q=${encodeURIComponent(query.trim())}&limit=${limit}`
      ),
      2500
    );

    if (isNonEmptyList(remoteItems)) {
      const existing = new Set(remoteItems.map((r) => r.link));
      const additional = archiveMapped.filter((a) => !existing.has(a.link));
      return [...remoteItems, ...additional].slice(0, Math.max(limit, 60));
    }

    return archiveMapped.slice(0, Math.max(limit, 60));
  },

  getDetail: async (postUrl: string): Promise<DetailData> => {
    const encodedUrl = encodeURIComponent(postUrl);
    const data = await withTimeout(
      request<DetailData | null>(`/api/detail?url=${encodedUrl}`),
      3500
    );
    if (data && typeof data === 'object' && data.title) {
      return { ...data, source: 'live' };
    }
    return buildLocalDetail(postUrl);
  },

  getRandom: async (): Promise<DetailData> => {
    // 50% chance to fetch live random API, 50% chance to pick from the archive
    if (Math.random() > 0.5) {
      const data = await withTimeout(request<DetailData | null>('/api/random'), 2500);
      if (data && data.url && data.title) return { ...data, source: 'live' };
    }

    const archive = await loadHentaiArchive();
    const pick = archive[Math.floor(Math.random() * archive.length)];
    if (!pick) {
      return buildLocalDetail('https://nekopoi.care/category/hentai/');
    }
    return buildLocalDetail(pick.link);
  },

  getSchedule: async (): Promise<string[]> => {
    const data = await withTimeout(request<string[] | null>('/api/schedule'), 2200);
    if (isNonEmptyList(data)) return data;

    const local = UPCOMING_ARCHIVE.map((item) => item.title).slice(0, 12);
    return local.length > 0 ? local : ['Belum ada jadwal rilis terbaru'];
  },

  startExtract: async (postUrl: string): Promise<ExtractResponse> => {
    const baseUrl = getApiBaseUrl();
    const encodedUrl = encodeURIComponent(postUrl);
    try {
      const res = await fetch(`${baseUrl}/api/extract?url=${encodedUrl}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) {
        return {
          success: false,
          message: `Server ekstraksi menolak permintaan (${res.status}).`,
        };
      }
      return (await res.json()) as ExtractResponse;
    } catch {
      return {
        success: false,
        message: 'Server ekstraksi tidak dapat dihubungi saat ini.',
      };
    }
  },

  getJobs: async (): Promise<JobsResponse> => {
    const baseUrl = getApiBaseUrl();
    try {
      const res = await fetch(`${baseUrl}/api/jobs`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return { success: false, jobs: [] };
      const json = (await res.json()) as JobsResponse;
      return { ...json, jobs: Array.isArray(json.jobs) ? json.jobs : [] };
    } catch {
      return { success: false, jobs: [] };
    }
  },

  getJobById: async (jobId: string): Promise<{ success: boolean; job?: JobItem; message?: string }> => {
    const baseUrl = getApiBaseUrl();
    let single: any = null;

    try {
      const res = await fetch(`${baseUrl}/api/job/${encodeURIComponent(jobId)}`, {
        headers: { Accept: 'application/json' },
      });
      if (res.ok) single = await res.json();
    } catch {
      // fall through to the jobs list
    }

    const singleJob = single?.job;
    if (singleJob && (singleJob.embedLinks?.length > 0 || singleJob.status === 'failed')) {
      return single;
    }

    // The single-job endpoint can stay stuck on "processing" even after the
    // background worker has finished (and failed with e.g. "Status: 403").
    // `/api/jobs` carries the authoritative status + error, so consult it.
    try {
      const res = await fetch(`${baseUrl}/api/jobs`, {
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const list = await res.json();
        const match: any = Array.isArray(list?.jobs)
          ? list.jobs.find((job: any) => job.id === jobId)
          : null;

        if (match) {
          const embedLinks: string[] = Array.isArray(match?.data?.embedLinks)
            ? match.data.embedLinks
            : Array.isArray(match?.embedLinks)
            ? match.embedLinks
            : [];
          const isDone = match.status === 'completed' || match.status === 'failed';
          const isFailed =
            match.status === 'failed' ||
            match?.data?.success === false ||
            (isDone && embedLinks.length === 0);
          const errorMessage = match?.data?.error || match?.error;

          if (isDone) {
            return {
              success: !isFailed,
              job: {
                id: jobId,
                status: isFailed ? 'failed' : 'completed',
                url: singleJob?.url || match?.data?.url || match?.url || '',
                embedLinks,
                error: errorMessage,
              },
              message: errorMessage,
            };
          }

          return {
            success: true,
            job: {
              id: jobId,
              status: match.status || 'processing',
              url: singleJob?.url || match?.data?.url || match?.url || '',
              embedLinks,
            },
          };
        }
      }
    } catch {
      // ignore and fall back to the single-job response
    }

    if (single) return single;
    return { success: false, message: 'Server job tidak dapat dihubungi.' };
  },

  getHentaiDirectory: async (): Promise<HentaiDirectoryItem[]> => {
    return loadHentaiArchive();
  },

  getJavDirectory: async (): Promise<JavDirectoryItem[]> => {
    return loadJavArchive();
  },

  getUpcomingSchedule: async (): Promise<UpcomingScheduleItem[]> => {
    return upcomingScheduleData as UpcomingScheduleItem[];
  },

  // Latest JAV posts harvested from the upstream catalog (used when the scraper API is empty)
  getJavRecent: async (): Promise<JavRecentItem[]> => {
    return JAV_RECENT;
  },
};
