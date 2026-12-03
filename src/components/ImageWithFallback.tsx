import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Film } from 'lucide-react';
import { getImageUrl, getProxyImageUrl } from '../utils/parser';

interface ImageWithFallbackProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  fallbackSrc?: string;
  containerClassName?: string;
  priority?: boolean;
  /**
   * Logical display width (in CSS px), used to request a smaller rendition
   * from the CDN when the original artwork is full-size.
   */
  requestWidth?: number;
}

/**
 * Image wrapper built for reliability first, performance second.
 *
 * Source order depends on the asset:
 *  - WordPress thumbnails (e.g. `...-300x165.jpg`) are already small → load
 *    them **directly** from the upstream host.
 *  - Full-size artwork (JAV covers) → load a resized CDN rendition first, then
 *    fall back to the original file.
 *
 * The gradient/shimmer sits *behind* the image and the `<img>` has no opacity
 * gate, so a slow load (or a missed `onLoad` on cached images) can never leave
 * a card blank. If every source fails, a themed cover with the title is shown.
 */
export const ImageWithFallback: React.FC<ImageWithFallbackProps> = ({
  src,
  alt = 'Thumbnail',
  className = '',
  containerClassName = '',
  priority = false,
  requestWidth = 400,
  ...props
}) => {
  const directSrc = useMemo(() => getImageUrl(src), [src]);
  const proxySrc = useMemo(
    () => getProxyImageUrl(directSrc, requestWidth),
    [directSrc, requestWidth]
  );

  const sources = useMemo(() => {
    if (!directSrc) return [] as string[];
    const isPreSizedThumbnail = /-\d{2,4}x\d{2,4}\.(jpe?g|png|webp)$/i.test(directSrc);
    const ordered = isPreSizedThumbnail
      ? [directSrc, proxySrc]
      : [proxySrc || directSrc, directSrc];
    return Array.from(new Set(ordered.filter(Boolean)));
  }, [directSrc, proxySrc]);

  const [attempt, setAttempt] = useState<number>(0);
  const [loaded, setLoaded] = useState<boolean>(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setAttempt(0);
    setLoaded(false);
  }, [directSrc, requestWidth]);

  const currentSrc = attempt < sources.length ? sources[attempt] : '';
  const failed = !currentSrc;

  // Some browsers finish cached images before React attaches `onLoad`.
  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setLoaded(true);
    }
  }, [currentSrc]);

  useEffect(() => {
    if (!currentSrc) return;
    const timer = setTimeout(() => {
      const img = imgRef.current;
      if (img && img.complete && img.naturalWidth > 0) setLoaded(true);
    }, 1200);
    return () => clearTimeout(timer);
  }, [currentSrc]);

  const handleError = () => {
    setAttempt((previous) => previous + 1);
  };

  return (
    <div className={`relative overflow-hidden bg-dark-900 ${containerClassName}`}>
      {/* Instant backdrop so cards never look empty while bytes arrive */}
      <div
        className="absolute inset-0 bg-gradient-to-br from-dark-850 via-dark-900 to-dark-950"
        aria-hidden
      />

      {/* Shimmer stays behind the artwork */}
      {!failed && !loaded && (
        <div
          className="absolute inset-0 bg-gradient-to-br from-dark-850 via-dark-900 to-dark-950"
          aria-hidden
        >
          <div className="absolute inset-y-0 -left-full w-[200%] bg-gradient-to-r from-transparent via-brand-rose/10 to-transparent animate-shimmer-wave" />
        </div>
      )}

      {!failed && (
        <img
          ref={imgRef}
          src={currentSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={handleError}
          className={className}
          {...(priority ? { fetchpriority: 'high' } : {})}
          {...props}
        />
      )}

      {failed && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-3 text-center">
          <div className="w-9 h-9 rounded-lg bg-dark-800/90 border border-slate-700/70 flex items-center justify-center shadow">
            <Film className="w-4 h-4 text-brand-rose/70" />
          </div>
          <span className="text-[10px] font-semibold text-slate-300 line-clamp-2 leading-tight px-1">
            {alt}
          </span>
        </div>
      )}
    </div>
  );
};
