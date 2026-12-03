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
 * Transforms hotlink-protected or CORS-restricted image URLs (such as nekopoi.care)
 * to load via WordPress Jetpack Photon CDN (i0.wp.com) which serves images with proper CORS headers.
 *
 * When `width` is provided, Photon is asked for a smaller, compressed rendition so
 * cards/thumbnails download only a few kilobytes instead of the full-size artwork.
 * WordPress thumbnail files (e.g. `...-300x165.jpg`) are already optimised and left
 * untouched.
 */
export function getImageUrl(url: string | undefined | null, width?: number): string {
  if (!url) return '';
  const cleanUrl = url.trim();

  let resolved = cleanUrl;

  // If URL contains nekopoi.care and hasn't been proxied yet
  if (cleanUrl.includes('nekopoi.care') && !cleanUrl.includes('wp.com')) {
    const pathWithoutProtocol = cleanUrl.replace(/^https?:\/\//i, '');
    resolved = `https://i0.wp.com/${pathWithoutProtocol}`;
  }

  const isPhoton = resolved.startsWith('https://i0.wp.com/');
  const isPreSizedThumbnail = /-\d{2,4}x\d{2,4}\.(jpe?g|png|webp)$/i.test(resolved);
  const alreadyHasWidth = /[?&]w=\d+/i.test(resolved);

  if (isPhoton && width && width > 0 && !isPreSizedThumbnail && !alreadyHasWidth) {
    const separator = resolved.includes('?') ? '&' : '?';
    resolved = `${resolved}${separator}w=${Math.round(width)}&quality=75`;
  }

  return resolved;
}
