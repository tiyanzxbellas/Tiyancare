/**
 * Client-side stream resolver for NekoPoi.
 *
 * Why this exists
 * ---------------
 * The public extraction API (`name-neko-api.vercel.app`) scrapes NekoPoi from
 * *its own* server IP. NekoPoi / the embed hosts answer those datacenter IPs
 * with `HTTP 403`, so every extraction job fails with "Status: 403".
 *
 * And since late 2026 the post page does **not** contain the player iframe in
 * its static HTML anymore: the theme builds the "Streaming" tabs from NekoPoi's
 * own JSON API. So parsing the page HTML alone finds nothing.
 *
 * The real source is:
 *   1. `GET https://nekopoi.care/wp-json/wp/v2/posts?slug=<slug>&_fields=id`
 *      → post id (WordPress REST, sends `Access-Control-Allow-Origin`).
 *   2. `GET https://nekopoi.care/wp-json/<random-namespace>/post2?id=<id>`
 *      → `{ stream: [{ link: "https://playmogo.com/e/..." }, ...] }`
 *      The namespace key is randomized, so it is discovered from
 *      `https://nekopoi.care/wp-json/` (`namespaces` array) and cached.
 *   3. Those embed URLs are loaded by the *user's browser* in an iframe, which
 *      is exactly what avoids the datacenter-IP block.
 *
 * Every step is tried directly first (the site allows CORS) and then through
 * public CORS proxies, so a blocked proxy or a rotated namespace never leaves
 * the player empty. Results are cached per page for 30 minutes; the
 * "Scrape Ulang" button bypasses the cache.
 */

export interface ScrapedStream {
  /** Absolute embed/stream URL (https when possible). */
  url: string;
  /** Human readable label, e.g. "Playmogo 1". */
  label: string;
  /** Hostname of the stream provider. */
  host: string;
  /** Detected quality ("360p", "720p", ...) when available. */
  quality: string | null;
}

const ORIGIN = 'https://nekopoi.care';
const CACHE_KEY = 'tiyancare:embed-scrape:v2';
const NS_CACHE_KEY = 'tiyancare:nekopoi-api-ns:v1';
const CACHE_TTL_MS = 30 * 60 * 1000;
const NS_TTL_MS = 6 * 60 * 60 * 1000;
/**
 * Namespace NekoPoi currently publishes for its player API. Only a seed so a
 * cold cache does not have to fetch `/wp-json/` first (that round trip can
 * cost seconds behind a blocked ISP); when it goes stale `post2` errors and
 * the resolver re-reads the index.
 */
const SEED_API_NAMESPACE =
  'F2fLJczDN8brzwYZ10yLkHopWiajORxHM7teaUIuJK3rAYx3RNAu44AXcTM7b191lMNRuNSDMg9sswLfIHH1Mb';
/**
 * Direct requests to nekopoi.care either answer fast or hang until the OS
 * gives up (some ISPs silently drop them), so keep this short: when it fails
 * we immediately retry through the CORS proxies in parallel.
 */
const DIRECT_TIMEOUT_MS = 4000;
const PROXY_TIMEOUT_MS = 6000;
const SERVER_PROXY_TIMEOUT_MS = 7000;

interface CacheEntry {
  at: number;
  streams: ScrapedStream[];
}

type CacheMap = Record<string, CacheEntry>;

/**
 * Hosts used for streaming players. Used only to prioritise and to recognise
 * player URLs inside raw HTML — never to hard-code one provider.
 */
const PLAYER_HOST_RE =
  /(dood|doodstream|streampoi|playmogo|streamtape|filemoon|mixdrop|voe|upstream|mp4upload|pixeldrain|hxfile|krakenfiles|embedsito|embed4me|wolfstream|guccihide|streamwish|vidhide|ok\.ru|rutube|sendvid|uqload|vidoza)/i;

/** Third-party hosts that never contain the video player. */
const NON_PLAYER_HOST_RE =
  /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|fbcdn|twitter|x\.com|instagram|discord|disqus|comentario|gravatar|cloudflareinsights|cloudflare|wp\.com|wordpress|w\.org|schema\.org|jquery|jsdelivr|unpkg|cdnjs|adsterra|popads|popcash|propellerads|onclickads|juicypop|histats|yandex|bing|pinterest|tiktok|telegram|whatsapp|ouo\.io|linkpoi|nekopoi\.care\/wp-content|chatango)/i;

interface ProxyBuilder {
  name: string;
  build: (target: string) => string;
}

/**
 * Public CORS proxies, tried in parallel — the fastest successful one wins.
 * Only used when a direct request is rejected by the browser (CORS/network).
 */
const PROXIES: ProxyBuilder[] = [
  {
    name: 'allorigins-raw',
    build: (target) => `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
  },
  {
    name: 'allorigins-get',
    build: (target) => `https://api.allorigins.win/get?url=${encodeURIComponent(target)}`,
  },
  {
    name: 'codetabs',
    build: (target) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  },
  {
    name: 'corsproxy',
    build: (target) => `https://corsproxy.io/?url=${encodeURIComponent(target)}`,
  },
];

/** Requests currently running, keyed by page URL. */
const inFlight = new Map<string, Promise<ScrapedStream[]>>();

/** Last failure reason, surfaced in the player UI for troubleshooting. */
let lastError: string | null = null;

/** Step-by-step trail of the last scrape, shown in the player error box. */
let debugLog: string[] = [];

export function getLastScrapeError(): string | null {
  return lastError;
}

export function getLastScrapeDebug(): string[] {
  return [...debugLog];
}

function logStep(line: string): void {
  if (debugLog.length < 16) debugLog.push(line);
  if (typeof console !== 'undefined') {
    // Handy when the player stays on the spinner: filter the console by [stream].
    console.info('[stream]', line);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'gagal';
}

/** Strip site decorations from a title before using it as a search key. */
function cleanSearchQuery(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(subtitle indonesia|sub indo|subtitle|batch|uncensored)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ------------------------------------------------------------------ cache */

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode / quota — caching is only an optimisation.
  }
}

function readCache(): CacheMap {
  return readJson<CacheMap>(CACHE_KEY, {});
}

function writeCache(pageUrl: string, streams: ScrapedStream[]): void {
  const cache = readCache();
  const kept = Object.entries(cache)
    .filter(([, value]) => value && Date.now() - value.at < CACHE_TTL_MS * 4)
    .slice(-24);
  const next: CacheMap = Object.fromEntries(kept);
  next[pageUrl] = { at: Date.now(), streams };
  writeJson(CACHE_KEY, next);
}

function readNamespaceCache(): string | null {
  const cached = readJson<{ ns?: string; at?: number }>(NS_CACHE_KEY, {});
  if (cached?.ns && cached.at && Date.now() - cached.at < NS_TTL_MS) return cached.ns;
  return null;
}

/* --------------------------------------------------------------- helpers */

function normalizeUrl(raw: string | null | undefined, base: string): string | null {
  if (!raw) return null;

  let value = String(raw)
    .trim()
    .replace(/&amp;/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&quot;/gi, '"')
    .replace(/[\u0000-\u001f\s]+/g, '');

  if (!value) return null;
  if (/^(javascript|data|blob|about|mailto|tel):/i.test(value)) return null;
  if (value === '#' || value.startsWith('#')) return null;

  if (value.startsWith('//')) value = `https:${value}`;

  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.protocol = 'https:';
    return url.toString();
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

function prettyHost(host: string, index = 0): string {
  const suffix = ` ${index + 1}`;
  if (host.includes('playmogo')) return `Playmogo${suffix}`;
  if (host.includes('dood')) return `DoodStream${suffix}`;
  if (host.includes('streampoi')) return `Streampoi${suffix}`;
  if (host.includes('streamtape')) return `StreamTape${suffix}`;
  if (host.includes('pixeldrain')) return `PixelDrain${suffix}`;
  if (host.includes('mp4upload')) return `Mp4Upload${suffix}`;
  if (host.includes('filemoon')) return `FileMoon${suffix}`;
  if (host.includes('mixdrop')) return `MixDrop${suffix}`;
  if (host.includes('voe')) return `VOE${suffix}`;
  const main = host.split('.').slice(-2, -1)[0] || host;
  return `${main.charAt(0).toUpperCase()}${main.slice(1)}${suffix}`;
}

function qualityFromText(text: string): string | null {
  const match = text.match(/\b(360|480|540|720|1080|2160)\s*p\b/i);
  return match ? `${match[1]}p` : null;
}

function looksLikePlayer(url: string): boolean {
  const host = hostOf(url);
  if (!host) return false;
  if (NON_PLAYER_HOST_RE.test(host) || NON_PLAYER_HOST_RE.test(url)) return false;
  if (PLAYER_HOST_RE.test(host)) return true;

  // Direct media (HLS / progressive mp4) is always playable.
  if (/\.(m3u8|mp4)(?:$|[?#])/i.test(url)) return true;

  // Unknown host: accept it only when the path clearly looks like a player.
  if (/\.(jpe?g|png|gif|webp|svg|css|js|woff2?|ico)(?:$|\?)/i.test(url)) return false;
  return /\/(?:e|v|d|embed|player|watch|stream)\//i.test(url);
}

function canonicalKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase().replace(/^www\./, '')}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

function makeStream(url: string, labelHint = '', index = 0): ScrapedStream {
  const host = hostOf(url);
  const quality = qualityFromText(labelHint) || qualityFromText(url);
  return {
    url,
    host,
    quality,
    label: quality ? `${prettyHost(host, index)} ${quality}` : prettyHost(host, index),
  };
}

/** Post slug from a NekoPoi URL, e.g. `/some-post/` → `some-post`. */
function slugFromPageUrl(pageUrl: string): string | null {
  try {
    const url = new URL(pageUrl);
    const segments = url.pathname
      .split('/')
      .filter(Boolean)
      .filter((segment) => !/^\d+$/.test(segment))
      .filter((segment) => !['feed', 'amp', 'page', 'print'].includes(segment.toLowerCase()));
    if (segments.length === 0) return null;

    // Use the last meaningful segment: `/hentai/<slug>/`, `/jav/<slug>/` and
    // `/<slug>/` all end with the content slug (and `/page/2/` is ignored).
    return segments[segments.length - 1].replace(/\.html?$/i, '') || null;
  } catch {
    return null;
  }
}

/* --------------------------------------------------------------- network */

async function fetchText(
  url: string,
  timeoutMs = DIRECT_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = () => controller.abort();
  signal?.addEventListener('abort', forwardAbort);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
      headers: {
        Accept: 'application/json,text/html,application/xhtml+xml,*/*;q=0.8',
      },
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const text = await response.text();
    if (!text || text.trim().length < 2) throw new Error('Respons kosong');
    return text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', forwardAbort);
  }
}

/** Resolve with the first fulfilled promise, reject when every promise fails. */
function firstFulfilled<T>(promises: Promise<T>[]): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let pending = promises.length;
    let settled = false;

    promises.forEach((promise) => {
      promise.then(
        (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        },
        () => {
          pending -= 1;
          if (pending === 0 && !settled) {
            reject(new Error('Semua jalur (langsung & proxy CORS) gagal.'));
          }
        }
      );
    });
  });
}

function parseJsonBody(text: string): unknown {
  const trimmed = text.trim();

  let body = trimmed;
  // allorigins `/get` wraps everything in `{ "contents": "..." }`.
  if (body.startsWith('{')) {
    try {
      const parsed = JSON.parse(body) as { contents?: unknown };
      if (typeof parsed.contents === 'string') body = parsed.contents.trim();
    } catch {
      // Not JSON — fall through and fail below.
    }
  }

  try {
    return JSON.parse(body);
  } catch {
    throw new Error('Respons bukan JSON');
  }
}

/** A race that can still accept new attempts after it has been started. */
function createRace<T>() {
  let pending = 0;
  let settled = false;
  let resolvePromise: (value: T) => void = () => {};
  let rejectPromise: (error: Error) => void = () => {};

  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });

  const add = (attempt: Promise<T>) => {
    pending += 1;
    attempt.then(
      (value) => {
        if (settled) return;
        settled = true;
        resolvePromise(value);
      },
      () => {
        pending -= 1;
        if (pending === 0 && !settled) {
          settled = true;
          rejectPromise(new Error('Semua jalur (langsung & proxy CORS) gagal.'));
        }
      }
    );
  };

  return { promise, add };
}

/**
 * GET a JSON endpoint: the direct request and the CORS proxies run together
 * (NekoPoi's WordPress REST allows cross-origin, so the direct one usually
 * wins), and the first valid answer is used.
 */
async function fetchJson(url: string): Promise<unknown> {
  // Direct request and CORS proxies are started together (proxies after a
  // short head start). Waiting for the direct request to fail first used to
  // add up to 4 s to *every* step of the resolver.
  const bust = url.includes('?') ? '&' : '?';
  const race = createRace<unknown>();
  // Proxies that lost the race are cancelled instead of finishing in the
  // background and competing with the player iframe for bandwidth.
  const cancel = new AbortController();

  race.add(fetchText(url, DIRECT_TIMEOUT_MS, cancel.signal).then(parseJsonBody));

  const startProxies = () => {
    PROXIES.forEach((proxy) => {
      const proxyUrl = proxy.build(url);
      const separator = proxyUrl.includes('?') ? '&' : '?';
      race.add(
        fetchText(
          `${proxyUrl}${separator}_=${Date.now()}${bust}source=tiyancare`,
          PROXY_TIMEOUT_MS,
          cancel.signal
        ).then(parseJsonBody)
      );
    });
  };

  const headStart = setTimeout(startProxies, 700);

  return race.promise.finally(() => {
    clearTimeout(headStart);
    cancel.abort();
  });
}

/**
 * The theme registers its API under a randomized namespace
 * (`<random-key>/api`), so it is discovered from the REST index and cached.
 */
async function getApiNamespace(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const cached = readNamespaceCache();
    if (cached) return cached;
    // Cold cache: answer immediately with the known key and refresh it in the
    // background so the player does not wait on `/wp-json/`.
    void discoverApiNamespace().catch(() => {});
    return SEED_API_NAMESPACE;
  }

  return discoverApiNamespace();
}

/** Re-read `/wp-json/` and store the randomized `<key>/api` namespace. */
async function discoverApiNamespace(): Promise<string | null> {
  const index = (await fetchJson(`${ORIGIN}/wp-json/`)) as { namespaces?: unknown };
  const namespaces = Array.isArray(index?.namespaces) ? (index.namespaces as string[]) : [];

  const candidate = namespaces.find(
    (ns) => typeof ns === 'string' && /\/api$/i.test(ns) && !/^(wp|oembed|aios|wp-site-health|wp-block-editor|wp-abilities)\b/i.test(ns)
  );

  if (!candidate) return null;

  writeJson(NS_CACHE_KEY, { ns: candidate, at: Date.now() });
  return candidate;
}

/** WordPress post id for a NekoPoi post slug (exact match). */
async function getPostIdsBySlug(slug: string): Promise<number[]> {
  if (!slug) return [];
  const data = (await fetchJson(
    `${ORIGIN}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&_fields=id`
  )) as Array<{ id?: number }> | null;

  if (!Array.isArray(data)) return [];
  return data.map((item) => item?.id).filter((id): id is number => typeof id === 'number');
}

interface ApiSearchItem {
  id?: number;
  title?: string;
  type?: string;
}

/**
 * NekoPoi's own search endpoint (`/<ns>/api/search?q=`). Unlike the WP search
 * it matches titles, returns the post id directly and marks the entry type
 * (`post` = episode/video, `hentai` = series without stream).
 */
async function apiSearchItems(query: string): Promise<ApiSearchItem[]> {
  if (!query.trim()) return [];

  const namespace = await getApiNamespace();
  if (!namespace) return [];

  const data = (await fetchJson(
    `${ORIGIN}/wp-json/${namespace}/search?q=${encodeURIComponent(query.trim())}`
  )) as { result?: unknown } | null;

  const items = Array.isArray(data?.result) ? (data.result as ApiSearchItem[]) : [];
  return items.filter((item) => typeof item?.id === 'number');
}

/**
 * `/hentai/<slug>/` and `/jav/<slug>/` are *series* pages: they have no post id
 * of their own (`post2?id=<seriesId>` returns `stream: []`), so the stream has
 * to come from one of their episode posts.
 */
async function getSeriesEpisodeIds(slug: string): Promise<number[]> {
  const words = slug.replace(/-/g, ' ').trim();
  if (!words) return [];

  const data = (await fetchJson(
    `${ORIGIN}/wp-json/wp/v2/posts?search=${encodeURIComponent(words)}` +
      '&per_page=8&orderby=date&order=desc&_fields=id,slug'
  )) as Array<{ id?: number; slug?: string }> | null;

  if (!Array.isArray(data)) return [];

  const base = slug.toLowerCase();
  const head = base.split('-').slice(0, 3).join('-');

  return data
    .filter((post) => {
      const postSlug = typeof post?.slug === 'string' ? post.slug.toLowerCase() : '';
      return postSlug.includes(base) || (head.length > 3 && postSlug.includes(head));
    })
    .map((post) => post.id)
    .filter((id): id is number => typeof id === 'number')
    .slice(0, 4);
}

/**
 * Read the series page and follow its episode links (`...-episode-6-...`) to
 * get post ids. Used when search endpoints cannot match the series.
 */
async function getEpisodeIdsFromSeriesPage(pageUrl: string): Promise<number[]> {
  const html = await fetchPageHtml(pageUrl);
  if (!html) return [];

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const slugs: string[] = [];

  doc.querySelectorAll('.episodelist a[href], .episodelist li a[href], a[href]').forEach((node) => {
    const url = normalizeUrl(node.getAttribute('href'), pageUrl);
    if (!url) return;
    if (!/episode[-_]?\d+/i.test(url)) return;

    const episodeSlug = slugFromPageUrl(url);
    if (episodeSlug && !slugs.includes(episodeSlug)) slugs.push(episodeSlug);
  });

  // Episode lists are chronological, so the newest entries are at the end.
  const ids: number[] = [];
  for (const episodeSlug of slugs.slice(-3).reverse()) {
    const found = await getPostIdsBySlug(episodeSlug);
    found.forEach((id) => {
      if (!ids.includes(id)) ids.push(id);
    });
    if (ids.length > 0) break;
  }

  return ids;
}

/** Resolve as soon as any branch returns a non-empty list. */
function firstNonEmpty(promises: Promise<ScrapedStream[]>[]): Promise<ScrapedStream[]> {
  return new Promise((resolve) => {
    let pending = promises.length;

    promises.forEach((promise) => {
      promise
        .then((streams) => {
          if (streams.length > 0) resolve(streams);
          else {
            pending -= 1;
            if (pending === 0) resolve([]);
          }
        })
        .catch(() => {
          pending -= 1;
          if (pending === 0) resolve([]);
        });
    });
  });
}

interface ServerProxyStream {
  url?: string;
  label?: string;
}

/**
 * Try the app's own `/api/streams` serverless endpoint first. It resolves the
 * stream server-side, so the player keeps working even when the user's browser
 * cannot reach `nekopoi.care` (ISP/DNS block) and no CORS proxy answers.
 */
async function fetchFromSiteProxy(pageUrl: string, title: string): Promise<ScrapedStream[]> {
  if (typeof window === 'undefined') return [];

  const cachedNamespace = readNamespaceCache();
  const namespaceParam = cachedNamespace ? `&ns=${encodeURIComponent(cachedNamespace)}` : '';
  const endpoint = `/api/streams?url=${encodeURIComponent(pageUrl)}&title=${encodeURIComponent(title)}${namespaceParam}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SERVER_PROXY_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });

    if (!response.ok) {
      logStep(`server proxy → HTTP ${response.status}`);
      return [];
    }

    const text = await response.text();
    // On plain static hosting / dev the route does not exist and the SPA HTML
    // is returned instead — treat that as "no proxy".
    if (!text.trim().startsWith('{')) {
      logStep('server proxy → tidak tersedia');
      return [];
    }

    const json = JSON.parse(text) as { streams?: ServerProxyStream[]; debug?: string[] };
    (json.debug || []).slice(0, 8).forEach((line) => logStep(`server: ${line}`));

    const items = Array.isArray(json.streams) ? json.streams : [];
    const streams: ScrapedStream[] = [];

    items.forEach((item) => {
      const url = normalizeUrl(item?.url, ORIGIN);
      if (!url) return;
      const host = hostOf(url);
      streams.push({
        url,
        host,
        quality: null,
        label: item?.label || prettyHost(host, streams.length),
      });
    });

    logStep(`server proxy → ${streams.length} stream`);
    return streams;
  } catch {
    logStep('server proxy → gagal');
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Post id of the page itself (WordPress REST slug lookup). This is the only
 * candidate that is guaranteed to be *this* page, so its streams win.
 */
async function getExactPostIds(pageUrl: string): Promise<number[]> {
  const slug = slugFromPageUrl(pageUrl) || '';
  if (!slug) return [];

  try {
    const ids = await getPostIdsBySlug(slug);
    logStep(`slug \"${slug}\" → ${ids.length} post`);
    return ids;
  } catch (error) {
    logStep(`slug \"${slug}\" gagal: ${errorText(error)}`);
    return [];
  }
}

/**
 * Fallback candidates for pages that are not posts (series pages): the newest
 * matching episodes. Search results are ordered by date, so these can point at
 * a *different* episode — they are only used when the exact id has no stream.
 */
async function getFallbackPostIds(pageUrl: string, title = ''): Promise<number[]> {
  const slug = slugFromPageUrl(pageUrl) || '';
  const ids: number[] = [];
  const add = (id?: number) => {
    if (typeof id === 'number' && !ids.includes(id)) ids.push(id);
  };

  const queries: string[] = [];
  const cleanTitle = cleanSearchQuery(title);
  const slugWords = slug.replace(/-/g, ' ').trim();
  if (cleanTitle) queries.push(cleanTitle);
  if (slugWords && slugWords.toLowerCase() !== cleanTitle.toLowerCase()) queries.push(slugWords);

  for (const query of queries) {
    try {
      const items = await apiSearchItems(query);
      const posts = items.filter((item) => item.type === 'post');
      logStep(`search \"${query}\" → ${items.length} hasil, ${posts.length} post`);
      posts.slice(0, 4).forEach((item) => add(item.id));
    } catch (error) {
      logStep(`search \"${query}\" gagal: ${errorText(error)}`);
    }
    if (ids.length > 0) return ids.slice(0, 4);
  }

  // WordPress REST search and the series page's own episode list, in parallel.
  const [restResult, episodeResult] = await Promise.allSettled([
    getSeriesEpisodeIds(slug),
    getEpisodeIdsFromSeriesPage(pageUrl),
  ]);

  if (restResult.status === 'fulfilled') {
    logStep(`wp search → ${restResult.value.length} post`);
    restResult.value.forEach(add);
  } else {
    logStep(`wp search gagal: ${errorText(restResult.reason)}`);
  }

  if (episodeResult.status === 'fulfilled') {
    logStep(`daftar episode → ${episodeResult.value.length} post`);
    episodeResult.value.forEach(add);
  } else {
    logStep(`daftar episode gagal: ${errorText(episodeResult.reason)}`);
  }

  return ids.slice(0, 4);
}

/** Ask NekoPoi's API for the stream list of one post id. */
async function fetchStreamsForPostId(postId: number): Promise<ScrapedStream[]> {
  let namespace = await getApiNamespace();
  if (!namespace) {
    logStep('namespace API tidak ditemukan');
    return [];
  }

  const request = async (ns: string) =>
    (await fetchJson(`${ORIGIN}/wp-json/${ns}/post2?id=${postId}`)) as
      | { stream?: unknown; error?: string }
      | null;

  const streamCount = (value: typeof payload) =>
    value && Array.isArray(value.stream) ? value.stream.length : 0;

  let payload = await request(namespace);

  // The cached (or seeded) namespace can go stale when the site rotates its
  // key. A rotated key does not always answer with an error — it can also
  // return an empty stream list, which used to leave the player empty forever
  // even though the post had servers. Re-read the key and ask once more.
  if (!payload || payload.error || streamCount(payload) === 0) {
    namespace = await getApiNamespace(true);
    if (!namespace) return [];
    payload = await request(namespace);
  }

  if (!payload || payload.error) {
    lastError = payload?.error
      ? `API NekoPoi: ${payload.error}`
      : 'API NekoPoi tidak mengembalikan data stream.';
    logStep(`post2?id=${postId} → error`);
    return [];
  }

  const rawStreams = Array.isArray(payload.stream) ? payload.stream : [];
  const result: ScrapedStream[] = [];
  const seen = new Set<string>();

  rawStreams.forEach((entry) => {
    const rawLink =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object'
        ? String(
            (entry as { link?: unknown; url?: unknown; file?: unknown }).link ??
              (entry as { url?: unknown }).url ??
              (entry as { file?: unknown }).file ??
              ''
          )
        : '';

    const url = normalizeUrl(rawLink, ORIGIN);
    if (!url) return;

    const key = canonicalKey(url);
    if (seen.has(key)) return;
    seen.add(key);

    result.push(makeStream(url, rawLink, result.length));
  });

  logStep(`post2?id=${postId} → ${result.length} stream`);
  return result;
}

/**
 * Ask NekoPoi's own JSON API for the current stream list of a page.
 * This is the endpoint the site's player uses, so it always reflects the
 * latest server/domain (playmogo, doodstream, streampoi, ...).
 */
async function getStreamsFromApi(pageUrl: string, title = ''): Promise<ScrapedStream[]> {
  // The fallback lookup starts immediately (so it costs no extra time when it
  // is needed) but its result is only used if this page has no stream of its
  // own — otherwise a series would play the newest episode instead of the one
  // that was opened.
  const fallback = getFallbackPostIds(pageUrl, title).catch(() => [] as number[]);

  const exactIds = await getExactPostIds(pageUrl);
  if (exactIds.length > 0) {
    const streams = await firstNonEmpty(exactIds.map((postId) => fetchStreamsForPostId(postId)));
    if (streams.length > 0) return streams;
  }

  const fallbackIds = await fallback;
  if (fallbackIds.length > 0) {
    const streams = await firstNonEmpty(fallbackIds.map((postId) => fetchStreamsForPostId(postId)));
    if (streams.length > 0) return streams;
  }

  if (exactIds.length === 0 && fallbackIds.length === 0) {
    lastError =
      'Tidak ada post/episode yang cocok dari slug maupun judul. Halaman mungkin belum punya episode.';
  } else if (!lastError) {
    lastError = 'Post ditemukan, tapi API NekoPoi tidak punya link stream untuk post itu.';
  }
  return [];
}

/* -------------------------------------------------------------- HTML path */

/**
 * Last-resort parser for the post page markup (older NekoPoi layouts still
 * ship `#nk-stream-N` iframes). Exported for tests.
 */
export function parseStreamsFromHtml(html: string, pageUrl: string): ScrapedStream[] {
  if (!html || html.length < 100) return [];

  const collected: ScrapedStream[] = [];
  const seen = new Set<string>();

  const push = (rawUrl: string | null | undefined, labelHint: string, trusted = false) => {
    if (!rawUrl) return;
    const url = normalizeUrl(rawUrl, pageUrl);
    if (!url) return;
    if (!trusted && !looksLikePlayer(url)) return;

    const key = canonicalKey(url);
    if (seen.has(key)) return;
    seen.add(key);

    collected.push(makeStream(url, labelHint, collected.length));
  };

  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    // Player containers are authoritative: accept whatever they point at.
    const trustedSelector = '#nk-stream-1 iframe, #nk-stream-2 iframe, #nk-stream-3 iframe, .nk-player-frame iframe, .nk-player iframe';
    doc.querySelectorAll(trustedSelector).forEach((node) => {
      const el = node as HTMLIFrameElement;
      const src =
        el.getAttribute('src') ||
        el.getAttribute('data-src') ||
        el.getAttribute('data-lazy-src') ||
        el.getAttribute('data-original');
      const hint = [
        el.getAttribute('title') || '',
        el.getAttribute('class') || '',
        el.getAttribute('id') || '',
        el.parentElement?.textContent?.slice(0, 120) || '',
      ].join(' ');
      push(src, hint, true);
    });

    // Any other iframe on the page, filtered by known player hosts.
    doc.querySelectorAll('iframe').forEach((node) => {
      const el = node as HTMLIFrameElement;
      const src =
        el.getAttribute('src') ||
        el.getAttribute('data-src') ||
        el.getAttribute('data-lazy-src') ||
        el.getAttribute('data-original');
      push(src, el.getAttribute('title') || '');
    });

    doc.querySelectorAll('video[src], video source[src]').forEach((node) => {
      push(node.getAttribute('src'), 'direct video', true);
    });
  } catch {
    // DOMParser is always available in the browser; ignore exotic failures.
  }

  // Escaped JSON / lazy attributes that DOMParser would not resolve.
  const decoded = html.replace(/\\\//g, '/').replace(/&amp;/gi, '&');
  (decoded.match(/https?:\/\/[^\s"'<>\\)]+/gi) || []).forEach((match) => push(match, ''));

  return collected.sort((a, b) => {
    const rank = (stream: ScrapedStream) =>
      stream.host.includes('playmogo') ? 0 : stream.host.includes('dood') ? 1 : stream.host.includes('streampoi') ? 2 : 3;
    return rank(a) - rank(b);
  });
}

/** Fetch the raw post HTML through the fastest working route. */
export async function fetchPageHtml(pageUrl: string, bypassProxyCache = false): Promise<string> {
  try {
    return await fetchText(pageUrl);
  } catch {
    // Direct page fetch blocked by CORS — use the proxies below.
  }

  const attempts = PROXIES.map((proxy) => {
    const proxyUrl = proxy.build(pageUrl);
    const separator = proxyUrl.includes('?') ? '&' : '?';
    const finalUrl = bypassProxyCache ? `${proxyUrl}${separator}_=${Date.now()}` : proxyUrl;
    return fetchText(finalUrl, PROXY_TIMEOUT_MS);
  });

  return firstFulfilled(attempts);
}

/* ------------------------------------------------------------ orchestrate */

export interface ScrapeOptions {
  /** Ignore the cached result and re-read the source ("Scrape Ulang"). */
  force?: boolean;
  /** Judul konten, dipakai untuk mencari episode kalau URL-nya halaman seri. */
  title?: string;
}

/**
 * Resolve every playable stream for a NekoPoi post/page URL.
 * Cached for 30 minutes per page; `force` bypasses the cache.
 */
export async function scrapeEmbedStreams(
  pageUrl: string,
  options: ScrapeOptions = {}
): Promise<ScrapedStream[]> {
  const target = pageUrl.trim();
  if (!target) return [];

  // The detail view can auto-scrape while the user presses "Scrape Ulang":
  // share a single request per page instead of hammering the endpoints.
  const running = inFlight.get(target);
  if (running) return running;

  if (!options.force) {
    const cached = readCache()[target];
    if (cached && cached.streams?.length && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.streams;
    }
  }

  const request = (async () => {
    lastError = null;
    debugLog = [];
    logStep(`halaman: ${target}`);

    const title = options.title || '';

    // Run the serverless resolver and the in-browser resolver in parallel and
    // take whichever answers first — this is what keeps the player from
    // staring at a spinner for a minute when one route is slow/blocked.
    const serverAttempt = fetchFromSiteProxy(target, title);
    const browserAttempt = getStreamsFromApi(target, title).catch((error) => {
      lastError = error instanceof Error ? error.message : 'Gagal menghubungi API NekoPoi.';
      return [] as ScrapedStream[];
    });

    const streams = await firstNonEmpty([serverAttempt, browserAttempt]);
    if (streams.length > 0) {
      writeCache(target, streams);
      return streams;
    }

    // 3) Fallback: parse the page markup (older layouts / iframe embeds).
    try {
      const html = await fetchPageHtml(target, Boolean(options.force));
      const markupStreams = parseStreamsFromHtml(html, target);
      if (markupStreams.length > 0) {
        writeCache(target, markupStreams);
        return markupStreams;
      }
      if (!lastError) lastError = 'API NekoPoi kosong dan halaman tidak memuat iframe player.';
    } catch (error) {
      if (!lastError) {
        lastError = error instanceof Error ? error.message : 'Halaman NekoPoi tidak bisa dibaca.';
      }
    }

    return [];
  })();

  inFlight.set(target, request);

  try {
    return await request;
  } finally {
    inFlight.delete(target);
  }
}

/** Drop cached scrape results (all pages, or a single page). */
export function clearScrapeCache(pageUrl?: string): void {
  try {
    if (!pageUrl) {
      localStorage.removeItem(CACHE_KEY);
      localStorage.removeItem(NS_CACHE_KEY);
      return;
    }
    const cache = readCache();
    if (cache[pageUrl]) {
      delete cache[pageUrl];
      writeJson(CACHE_KEY, cache);
    }
  } catch {
    // ignore
  }
}
