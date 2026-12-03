import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Film, Sparkles } from 'lucide-react';
import { getImageUrl, getProxyImageUrl } from '../utils/parser';

interface ImageWithFallbackProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  fallbackSrc?: string;
  containerClassName?: string;
  priority?: boolean;
  /**
   * Logical display width (in CSS px). Used to request a smaller rendition
   * from the CDN when the original artwork is full-size.
   */
  requestWidth?: number;
}

/**
 * Image wrapper: fast CDN first, original host as backup.
 *
 *  - NekoPoi artwork is served through the Photon CDN (global edge cache,
 *    resized to the width actually displayed). Loading thumbnails straight
 *    from `nekopoi.care` was the reason some cards took ~1 minute: browsers
 *    keep a slow image request open for a long time before firing `error`,
 *    so the fallback never got a chance.
 *  - If the CDN fails, the original URL is tried; if that fails too, a themed
 *    cover with the title is shown.
 *  - A visible shimmer + pulsing sparkle overlay is displayed **above** the
 *    image while it loads and is dismissed by `onLoad`, by polling
 *    `img.complete`, or by a safety timeout — so it can never cover a poster
 *    forever.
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
    // Photon first (fast + resized), original host as the fallback.
    const ordered = [proxySrc || directSrc, directSrc];
    return Array.from(new Set(ordered.filter(Boolean)));
  }, [directSrc, proxySrc]);

  const [attempt, setAttempt] = useState<number>(0);
  const [loaded, setLoaded] = useState<boolean>(false);
  const [overlayVisible, setOverlayVisible] = useState<boolean>(true);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setAttempt(0);
    setLoaded(false);
    setOverlayVisible(true);
  }, [directSrc, requestWidth]);

  const currentSrc = attempt < sources.length ? sources[attempt] : '';
  const failed = !currentSrc;

  // Fade the loading overlay out instead of removing it abruptly.
  useEffect(() => {
    if (!loaded) {
      setOverlayVisible(true);
      return;
    }
    const timer = setTimeout(() => setOverlayVisible(false), 320);
    return () => clearTimeout(timer);
  }, [loaded]);

  // Cached images can finish before React attaches `onLoad`.
  useEffect(() => {
    if (loaded || !currentSrc) return;
    const interval = setInterval(() => {
      const img = imgRef.current;
      if (img && img.complete && img.naturalWidth > 0) setLoaded(true);
    }, 400);
    // Never leave the loading overlay on top of a rendered poster.
    const safety = setTimeout(() => setLoaded(true), 10000);
    return () => {
      clearInterval(interval);
      clearTimeout(safety);
    };
  }, [currentSrc, loaded]);

  const handleError = () => {
    setLoaded(false);
    setAttempt((previous) => previous + 1);
  };

  return (
    <div className={`relative overflow-hidden bg-dark-900 ${containerClassName}`}>
      {/* Instant backdrop so cards never look empty while bytes arrive */}
      <div
        className="absolute inset-0 bg-gradient-to-br from-dark-850 via-dark-900 to-dark-950"
        aria-hidden
      />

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
          className={`${className} transition-[opacity,filter] duration-500 ease-out ${
            loaded ? 'opacity-100 blur-0' : 'opacity-90 blur-[2px]'
          }`}
          {...(priority ? { fetchpriority: 'high' } : {})}
          {...props}
        />
      )}

      {/* Loading animation (shimmer wave + pulsing sparkle), always on top but
          pointer-events-none and auto-dismissed once the image is ready. */}
      {!failed && overlayVisible && (
        <div
          className={`pointer-events-none absolute inset-0 z-10 overflow-hidden bg-dark-950/75 transition-opacity duration-300 ease-out ${
            loaded ? 'opacity-0' : 'opacity-100'
          }`}
        >
          <div className="absolute inset-0 overflow-hidden">
            <div className="absolute inset-y-0 -left-full w-[200%] bg-gradient-to-r from-transparent via-brand-rose/25 to-transparent animate-shimmer-wave" />
          </div>
          <div className="absolute inset-0 flex items-center justify-center">
            <span className="absolute w-9 h-9 rounded-full bg-brand-rose/20 animate-ping" />
            <Sparkles
              className="relative w-5 h-5 text-brand-pink fill-brand-pink/40 animate-spin"
              style={{ animationDuration: '2.5s' }}
            />
          </div>
        </div>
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
