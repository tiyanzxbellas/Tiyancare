/**
 * Client-side fallback scraper for NekoPoi post pages.
 *
 * Why this exists
 * ---------------
 * The public extraction API (`name-neko-api.vercel.app`) scrapes NekoPoi from
 * *its own* server IP. NekoPoi / the embed hosts (DoodStream, Streampoi,
 * Playmogo, ...) regularly answer those datacenter IPs with `HTTP 403`, and the
 * embed hosts also change domains every few weeks. The result: every
 * extraction job fails with "Status: 403" and the player stays empty.
 *
 * The post page itself is still publicly readable, and it already contains the
 * `<iframe>` players inside `#nk-stream-1`, `#nk-stream-2`, `#nk-stream-3`
 * (`.nk-player-frame`). Those iframes are then loaded by the *user's* browser,
 * which is exactly what the extraction API itself recommends. So instead of
 * trusting the backend result, we fetch the raw HTML through a public CORS
 * proxy, parse the player iframes ourselves, and hand them to the player.
 *
 * Nothing here is hard-coded per host: every embed URL is read from the live
 * HTML, so when NekoPoi swaps a server/domain the next scrape simply picks up
 * the new link.
 */

export interface ScrapedStream {
  /** Absolute embed/stream URL (https when possible). */
  url: string;
  /** Human readable label, e.g. "DoodStream 360p". */
  label: string;
  /** Hostname of the stream provider. */
  host: string;
  /** Detected quality ("360p", "720p", ...) when available. */
  quality: string | null;
}

const CACHE_KEY = 'tiyancare:embed-scrape:v1';
const CACHE_TTL_MS = 30 * 60 * 1000;

interface CacheEntry {
  at: number;
  streams: ScrapedStream[];
}

type CacheMap = Record<string, CacheEntry>;

/**
 * Hosts that are used for streaming players. Used only to *prioritise* and to
 * recognise player URLs inside the raw HTML (including escaped JSON strings).
 */
const PLAYER_HOST_RE =
  /(dood|doodstream|streampoi|playmogo|streamtape|filemoon|mixdrop|voe|upstream|mp4upload|pixeldrain|hxfile|krakenfiles|embedsito|embed4me|wolfstream|guccihide|streamwish|vidhide|ok\.ru|rutube|sendvid|uqload|vidoza)/i;

/** Third-party hosts that never contain the video player. */
const NON_PLAYER_HOST_RE =
  /(google|gstatic|doubleclick|googletagmanager|google-analytics|facebook|fbcdn|twitter|x\.com|instagram|discord|disqus|comentario|gravatar|cloudflareinsights|cloudflare|wp\.com|wordpress|w\.org|schema\.org|jquery|jsdelivr|unpkg|cdnjs|adsterra|popads|popcash|propellerads|onclickads|juicypop|histats|yandex|bing|pinterest|tiktok|telegram|whatsapp|ouo\.io|linkpoi|nekopoi\.care\/wp-content)/i;

interface ProxyBuilder {
  name: string;
  build: (target: string) => string;
}

/**
 * Public CORS proxies, tried in parallel — the fastest successful one wins.
 * More than one is listed because these free services go up and down.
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

const FETCH_TIMEOUT_MS = 15000;

/** Requests currently running, keyed by page URL. */
const inFlight = new Map<string, Promise<ScrapedStream[]>>();

function readCache(): CacheMap {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as CacheMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeCache(pageUrl: string, streams: ScrapedStream[]): void {
  try {
    const cache = readCache();
    const entries = Object.entries(cache)
      .filter(([, value]) => value && Date.now() - value.at < CACHE_TTL_MS * 4)
      .slice(-24);
    const next: CacheMap = Object.fromEntries(entries);
    next[pageUrl] = { at: Date.now(), streams };
    localStorage.setItem(CACHE_KEY, JSON.stringify(next));
  } catch {
    // Private mode / quota exceeded — caching is only an optimisation.
  }
}

/** Normalise a scraped URL (protocol-relative, escaped slashes, entities). */
function normalizeUrl(raw: string, base: string): string | null {
  if (!raw) return null;

  let value = raw
    .trim()
    .replace(/&amp;/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&quot;/gi, '"')
    .replace(/[\u0000-\u001f\s]+/g, '');

  if (!value) return null;

  // Drop tracking/navigation values that are not real URLs.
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

function prettyHost(host: string): string {
  if (!host) return 'Server';
  if (host.includes('dood')) return 'DoodStream';
  if (host.includes('streampoi')) return 'Streampoi';
  if (host.includes('playmogo')) return 'Playmogo';
  if (host.includes('streamtape')) return 'StreamTape';
  if (host.includes('pixeldrain')) return 'PixelDrain';
  if (host.includes('mp4upload')) return 'Mp4Upload';
  if (host.includes('filemoon')) return 'FileMoon';
  if (host.includes('mixdrop')) return 'MixDrop';
  if (host.includes('voe')) return 'VOE';
  const main = host.split('.').slice(-2, -1)[0] || host;
  return main.charAt(0).toUpperCase() + main.slice(1);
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

  // Unknown host: accept it only when the path clearly looks like a player
  // (e.g. /e/xxxx, /embed/xxxx, /v/xxxx) and it is not an image/asset.
  if (/\.(jpe?g|png|gif|webp|svg|css|js|woff2?|ico)(?:$|\?)/i.test(url)) return false;
  // Direct media (HLS / progressive mp4) is always playable.
  if (/\.(m3u8|mp4)(?:$|[?#])/i.test(url)) return true;
  return /\/(?:e|v|d|embed|player|watch|stream)\//i.test(url);
}

function streamPriority(stream: ScrapedStream): number {
  if (stream.host.includes('dood')) return 0;
  if (stream.host.includes('streampoi')) return 1;
  if (stream.host.includes('playmogo')) return 2;
  if (/\.(m3u8|mp4)(?:$|\?)/i.test(stream.url)) return 3;
  return 5;
}

function canonicalKey(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname.toLowerCase().replace(/^www\./, '')}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase();
  }
}

/**
 * Extract every playable stream from a NekoPoi post page.
 * Exported for tests / debugging.
 */
export function parseStreamsFromHtml(html: string, pageUrl: string): ScrapedStream[] {
  if (!html || html.length < 100) return [];

  const collected: ScrapedStream[] = [];
  const seen = new Set<string>();

  const push = (rawUrl: string | null | undefined, labelHint: string) => {
    if (!rawUrl) return;
    const url = normalizeUrl(rawUrl, pageUrl);
    if (!url) return;
    if (!looksLikePlayer(url)) return;

    const key = canonicalKey(url);
    if (seen.has(key)) return;
    seen.add(key);

    const host = hostOf(url);
    const quality = qualityFromText(labelHint) || qualityFromText(url) || null;
    const label = quality ? `${prettyHost(host)} ${quality}` : prettyHost(host);

    collected.push({ url, label, host, quality });
  };

  // 1) The authoritative markup: the streaming tabs on the post page.
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const selector = [
      '#nk-stream-1 iframe',
      '#nk-stream-2 iframe',
      '#nk-stream-3 iframe',
      '.nk-player-frame iframe',
      '.nk-player iframe',
      'iframe',
    ].join(', ');

    doc.querySelectorAll(selector).forEach((node) => {
      const el = node as HTMLIFrameElement;
      const src =
        el.getAttribute('src') ||
        el.getAttribute('data-src') ||
        el.getAttribute('data-lazy-src') ||
        el.getAttribute('data-original');
      const hint = [
        el.getAttribute('title') || '',
        el.getAttribute('name') || '',
        el.getAttribute('class') || '',
        el.getAttribute('id') || '',
        el.getAttribute('data-quality') || '',
        el.parentElement?.textContent?.slice(0, 120) || '',
      ].join(' ');
      push(src, hint);
    });

    // Direct <video> / <source> playback (some posts ship an mp4/m3u8 source).
    doc.querySelectorAll('video[src], video source[src]').forEach((node) => {
      push(node.getAttribute('src'), 'direct video');
    });
  } catch {
    // DOMParser is always available in the browser; ignore exotic failures.
  }

  // 2) Raw HTML fallback: escaped JSON (`https:\/\/host\/e\/id`) or lazy-loaded
  //    attributes that DOMParser would not resolve. This is what keeps working
  //    when NekoPoi changes the embed markup again.
  const decoded = html.replace(/\\\//g, '/').replace(/&amp;/gi, '&');
  const urlRe = /https?:\/\/[^\s"'<>\\)]+/gi;
  const matches = decoded.match(urlRe) || [];
  matches.forEach((match) => push(match, ''));

  // 3) Protocol-relative URLs inside attributes, e.g. src="//dood.xxx/e/abc".
  const protoRe = /(?:src|data-src|data-lazy-src|href)\s*=\s*["'](\/\/[^"']+)["']/gi;
  let protoMatch: RegExpExecArray | null;
  while ((protoMatch = protoRe.exec(decoded)) !== null) {
    push(protoMatch[1], '');
  }

  return collected.sort((a, b) => streamPriority(a) - streamPriority(b));
}

async function fetchWithTimeout(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
      headers: { Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' },
    });

    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    let text = await response.text();
    const trimmed = text.trim();

    // allorigins `/get` wraps the page in `{ "contents": "<html>..." }`.
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as { contents?: string; status?: unknown };
        if (typeof parsed.contents === 'string' && parsed.contents.length > 0) {
          text = parsed.contents;
        }
      } catch {
        // Not JSON after all — keep the original body.
      }
    }

    if (text.length < 200) throw new Error('Respons kosong dari proxy CORS');
    if (!/<(?:html|body|iframe|div)/i.test(text)) throw new Error('Bukan HTML');

    return text;
  } finally {
    clearTimeout(timer);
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
            reject(new Error('Semua proxy CORS gagal mengambil halaman NekoPoi.'));
          }
        }
      );
    });
  });
}

/** Fetch the raw post page HTML through the fastest working CORS proxy. */
export async function fetchPageHtml(pageUrl: string, bypassProxyCache = false): Promise<string> {
  const attempts = PROXIES.map((proxy) => {
    const proxyUrl = proxy.build(pageUrl);
    // CORS proxies cache aggressively; a unique query value forces a fresh
    // read of the NekoPoi page when the user presses "Scrape Ulang".
    const finalUrl = bypassProxyCache
      ? `${proxyUrl}${proxyUrl.includes('?') ? '&' : '?'}_=${Date.now()}`
      : proxyUrl;
    return fetchWithTimeout(finalUrl);
  });
  return firstFulfilled(attempts);
}

export interface ScrapeOptions {
  /** Ignore the cached result and re-read the page (the "Scrape Ulang" flow). */
  force?: boolean;
}

/**
 * Read the live NekoPoi page and return every playable stream found.
 * Results are cached for 30 minutes per page URL.
 */
export async function scrapeEmbedStreams(
  pageUrl: string,
  options: ScrapeOptions = {}
): Promise<ScrapedStream[]> {
  const target = pageUrl.trim();
  if (!target) return [];

  // The detail view can auto-scrape and the user can press "Scrape Ulang" at
  // the same time; share one request per page instead of hammering the proxy.
  const running = inFlight.get(target);
  if (running) return running;

  if (!options.force) {
    const cached = readCache()[target];
    if (cached && cached.streams?.length && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.streams;
    }
  }

  const request = (async () => {
    const html = await fetchPageHtml(target, Boolean(options.force));
    const streams = parseStreamsFromHtml(html, target);
    if (streams.length > 0) writeCache(target, streams);
    return streams;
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
      return;
    }
    const cache = readCache();
    if (cache[pageUrl]) {
      delete cache[pageUrl];
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    }
  } catch {
    // ignore
  }
}
