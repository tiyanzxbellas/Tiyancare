export interface ParsedDescription {
  japaneseTitle?: string;
  producer?: string;
  type?: string;
  status?: string;
  genres?: string[];
  duration?: string;
  score?: string;
}

export function parseDescription(desc?: string | null): ParsedDescription {
  if (!desc) return {};

  const result: ParsedDescription = {};

  // Parse Skor
  const scoreMatch = desc.match(/Skor:\s*([0-9.]+)/i);
  if (scoreMatch) result.score = scoreMatch[1];

  // Parse Durasi
  const durationMatch = desc.match(/Durasi:\s*([0-9a-zA-Z\s]+?)(?:Skor:|$)/i);
  if (durationMatch) result.duration = durationMatch[1].trim();

  // Parse Produser
  const producerMatch = desc.match(/Produser:\s*([^Tipe:]+?)(?:Tipe:|$)/i);
  if (producerMatch) result.producer = producerMatch[1].trim();

  // Parse Tipe
  const typeMatch = desc.match(/Tipe:\s*([^Status:]+?)(?:Status:|$)/i);
  if (typeMatch) result.type = typeMatch[1].trim();

  // Parse Status
  const statusMatch = desc.match(/Status:\s*([^Genre:]+?)(?:Genre:|$)/i);
  if (statusMatch) result.status = statusMatch[1].trim();

  // Parse Genre
  const genreMatch = desc.match(/Genre:\s*([^Durasi:]+?)(?:Durasi:|$)/i);
  if (genreMatch) {
    result.genres = genreMatch[1]
      .split(',')
      .map((g) => g.trim())
      .filter(Boolean);
  }

  // Parse Nama Jepang
  const jpMatch = desc.match(/Nama Jepang:\s*([^Produser:]+?)(?:Produser:|$)/i);
  if (jpMatch) result.japaneseTitle = jpMatch[1].trim();

  return result;
}

export function cleanTitle(rawTitle: string): string {
  if (!rawTitle) return '';
  return rawTitle
    .replace(/^\[(NEW Release|4K|L2D|L2D SUB INDO|SUB INDO|HD)\]\s*/i, '')
    .trim();
}

export function extractEpisodeNumber(title: string): string | null {
  const match = title.match(/Episode\s*([0-9]+)/i);
  return match ? `Ep ${match[1]}` : null;
}

/**
 * Returns the image URL exactly as provided by the upstream catalogue.
 *
 * We now load artwork directly from the source host: the `<img>` tag sends no
 * referrer, so hotlink rules do not apply, and the browser can cache it
 * normally. (The previous Photon-only rewrite rate-limited a lot of requests,
 * which made posters appear broken or never load.)
 */
export function getImageUrl(url: string | undefined | null): string {
  return url ? url.trim() : '';
}

/**
 * Photon CDN variant of an image URL, used only as a fallback when the direct
 * upstream host rejects the request. `width` asks Photon for a smaller,
 * compressed rendition (e.g. `?w=360&quality=75`).
 */
export function getProxyImageUrl(url: string | undefined | null, width?: number): string {
  if (!url) return '';
  const cleanUrl = url.trim();
  if (!cleanUrl.includes('nekopoi.care') || cleanUrl.includes('wp.com')) {
    return '';
  }

  const pathWithoutProtocol = cleanUrl.replace(/^https?:\/\//i, '');
  let resolved = `https://i0.wp.com/${pathWithoutProtocol}`;

  const isPreSizedThumbnail = /-\d{2,4}x\d{2,4}\.(jpe?g|png|webp)$/i.test(resolved);
  const alreadyHasWidth = /[?&]w=\d+/i.test(resolved);

  if (width && width > 0 && !isPreSizedThumbnail && !alreadyHasWidth) {
    const separator = resolved.includes('?') ? '&' : '?';
    resolved = `${resolved}${separator}w=${Math.round(width)}&quality=75`;
  }

  return resolved;
}
