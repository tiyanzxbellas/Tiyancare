/**
 * Same-origin stream resolver for NekoPoi (Vercel Serverless Function).
 *
 * The browser can usually talk to NekoPoi's WordPress REST API directly, but
 * some ISPs/proxies block it, and the public CORS proxies are flaky. This
 * endpoint does the same resolution server-side and returns a small JSON
 * payload, which makes the player work even when the client cannot reach
 * nekopoi.care at all.
 *
 * Flow (same as `src/utils/scrapeEmbed.ts`):
 *   1. exact post slug -> id
 *   2. NekoPoi search API (title / slug) -> post ids
 *   3. WP REST search -> post ids
 *   4. `/<namespace>/api/post2?id=<postId>` -> stream[].link
 */

const ORIGIN = 'https://nekopoi.care';
const FETCH_TIMEOUT = 7000;

/** Namespace survives between warm invocations (it rarely rotates). */
let cachedNamespace: string | null = null;

type Stream = { url: string; label: string; host: string };
type Json = Record<string, unknown>;

function timeout(ms: number): AbortSignal | undefined {
  try {
    return AbortSignal.timeout(ms);
  } catch {
    return undefined;
  }
}

async function getText(url: string): Promise<string> {
  const response = await fetch(url, {
    signal: timeout(FETCH_TIMEOUT),
    headers: {
      Accept: 'application/json,text/html,*/*;q=0.8',
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36',
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

/** GET a NekoPoi JSON endpoint; falls back to a CORS proxy server-side. */
async function getJson(target: string): Promise<unknown> {
  try {
    return JSON.parse(await getText(target));
  } catch {
    // Direct request blocked from this datacenter IP — proxy it.
  }

  const proxies = [
    `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`,
    `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`,
  ];

  const errors: string[] = [];
  for (const proxy of proxies) {
    try {
      const body = await getText(proxy);
      if (body.trim().startsWith('<')) throw new Error('bukan JSON');
      return JSON.parse(body);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : 'gagal');
    }
  }

  throw new Error(`Semua jalur gagal (${errors.join(', ')})`);
}

function slugFromUrl(pageUrl: string): string {
  const path = new URL(pageUrl).pathname
    .split('/')
    .filter(Boolean)
    .filter((segment) => !/^\d+$/.test(segment))
    .filter((segment) => !['feed', 'amp', 'page', 'print'].includes(segment.toLowerCase()));
  if (path.length === 0) return '';
  return path[path.length - 1].replace(/\.html?$/i, '');
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return '';
  }
}

function labelFor(host: string, index: number): string {
  const suffix = ` ${index + 1}`;
  if (host.includes('playmogo')) return `Playmogo${suffix}`;
  if (host.includes('dood')) return `DoodStream${suffix}`;
  if (host.includes('streampoi')) return `Streampoi${suffix}`;
  if (host.includes('streamtape')) return `StreamTape${suffix}`;
  const name = host.split('.').slice(-2, -1)[0] || 'Server';
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}${suffix}`;
}

function toStreams(raw: unknown): Stream[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  const streams: Stream[] = [];

  list.forEach((entry) => {
    const link =
      typeof entry === 'string'
        ? entry
        : entry && typeof entry === 'object'
        ? String(
            (entry as Json).link ?? (entry as Json).url ?? (entry as Json).file ?? ''
          )
        : '';

    if (!/^https?:\/\//i.test(link)) return;

    const url = link.replace(/\\\//g, '/').replace(/^http:\/\//i, 'https://');
    if (seen.has(url)) return;
    seen.add(url);

    const host = hostOf(url);
    streams.push({ url, host, label: labelFor(host, streams.length) });
  });

  return streams;
}

export default async function handler(req: any, res: any) {
  const url = new URL(req.url, 'https://localhost');
  const pageUrl = (url.searchParams.get('url') || '').trim();
  const title = (url.searchParams.get('title') || '').trim();
  const nsParamRaw = (url.searchParams.get('ns') || '').trim();
  const nsParam = /^[A-Za-z0-9]{8,}\/api$/i.test(nsParamRaw) ? nsParamRaw : '';

  if (!/^https:\/\/(www\.)?nekopoi\.care\//i.test(pageUrl)) {
    res.status(400).json({ error: 'Hanya URL nekopoi.care yang didukung.', streams: [], debug: [] });
    return;
  }

  const debug: string[] = [`halaman: ${pageUrl}`];

  try {
    const slug = slugFromUrl(pageUrl);
    debug.push(`slug: ${slug}`);

    // The theme registers its API under a random namespace. Use the one the
    // client already cached (avoid fetching the huge /wp-json/ index), then the
    // module cache, and only then discover it.
    let namespace: string | null = nsParam || cachedNamespace;
    if (!namespace) {
      const index = (await getJson(`${ORIGIN}/wp-json/`)) as { namespaces?: string[] };
      namespace =
        (index?.namespaces || []).find(
          (ns) => /\/api$/i.test(ns) && !/^(wp|oembed|aios|wp-site-health|wp-block-editor|wp-abilities)\b/i.test(ns)
        ) || null;
    }
    if (namespace) cachedNamespace = namespace;
    debug.push(`namespace: ${namespace ? 'ok' : 'tidak ada'}`);

    const candidates: number[] = [];
    const add = (id: unknown) => {
      if (typeof id === 'number' && !candidates.includes(id)) candidates.push(id);
    };

    // 1) Exact post slug.
    const exact = (await getJson(
      `${ORIGIN}/wp-json/wp/v2/posts?slug=${encodeURIComponent(slug)}&_fields=id`
    )) as Array<{ id?: number }>;
    (Array.isArray(exact) ? exact : []).forEach((post) => add(post?.id));
    debug.push(`slug → ${candidates.length} post`);

    // 2) NekoPoi search API by title, then by slug words.
    if (candidates.length === 0) {
      const queries = [title, slug.replace(/-/g, ' ')]
        .map((q) => q.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean);

      if (namespace) {
        for (const query of queries) {
          if (candidates.length > 0) break;
          const found = (await getJson(
            `${ORIGIN}/wp-json/${namespace}/search?q=${encodeURIComponent(query)}`
          )) as { result?: Array<{ id?: number; type?: string }> };

          const posts = (found?.result || []).filter((item) => item.type === 'post');
          posts.forEach((post) => add(post.id));
          debug.push(`search "${query}" → ${posts.length} post`);
        }
      }
    }

    if (candidates.length === 0) {
      res.status(200).json({ streams: [], debug: [...debug, 'tidak ada post/episode yang cocok'] });
      return;
    }

    // 3) Ask for the stream list of each candidate.
    if (!namespace) throw new Error('Namespace API NekoPoi tidak ditemukan');

    for (const postId of candidates.slice(0, 4)) {
      const payload = (await getJson(
        `${ORIGIN}/wp-json/${namespace}/post2?id=${postId}`
      )) as { stream?: unknown };

      const streams = toStreams(payload?.stream);
      debug.push(`post2?id=${postId} → ${streams.length} stream`);
      if (streams.length > 0) {
        res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=3600');
        res.status(200).json({ streams, debug });
        return;
      }
    }

    res.status(200).json({ streams: [], debug: [...debug, 'post ada tapi stream kosong'] });
  } catch (error) {
    res.status(200).json({
      streams: [],
      debug: [...debug, `error: ${error instanceof Error ? error.message : 'tidak diketahui'}`],
    });
  }
}
