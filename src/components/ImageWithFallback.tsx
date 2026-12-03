import React, { useEffect, useMemo, useState } from 'react';
import { Film } from 'lucide-react';
import { getImageUrl } from '../utils/parser';

interface ImageWithFallbackProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  fallbackSrc?: string;
  containerClassName?: string;
  priority?: boolean;
  /**
   * Logical display width (in CSS px). Used to request a smaller, compressed
   * rendition from the Photon CDN instead of downloading the full artwork.
   */
  requestWidth?: number;
}

/**
 * Image wrapper tuned for speed:
 *  - an instant gradient backdrop means there is never a blank/「slow」 rectangle
 *  - Photon URLs are requested at the size actually needed (few KB instead of ~200 KB)
 *  - a single direct-URL retry happens immediately on error (no artificial 1s/2s delays)
 *  - if every source fails, a themed cover with the title replaces the old
 *    "Poster Preview / tidak tersedia" text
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
  const directSrc = useMemo(() => (src ? String(src).trim() : ''), [src]);
  const optimizedSrc = useMemo(
    () => getImageUrl(directSrc, requestWidth),
    [directSrc, requestWidth]
  );

  const [loaded, setLoaded] = useState<boolean>(false);
  const [failed, setFailed] = useState<boolean>(false);
  const [usingDirect, setUsingDirect] = useState<boolean>(false);

  useEffect(() => {
    setLoaded(false);
    setFailed(false);
    setUsingDirect(false);
  }, [directSrc, requestWidth]);

  const currentSrc = usingDirect || !optimizedSrc ? directSrc : optimizedSrc;
  const hasImage = Boolean(currentSrc) && !failed;

  const handleError = () => {
    // CDN failed → try the original host once, right away.
    if (!usingDirect && directSrc && directSrc !== optimizedSrc) {
      setUsingDirect(true);
      return;
    }
    setFailed(true);
  };

  return (
    <div className={`relative overflow-hidden bg-dark-900 ${containerClassName}`}>
      {/* Instant backdrop so cards never look empty while bytes arrive */}
      <div
        className="absolute inset-0 bg-gradient-to-br from-dark-850 via-dark-900 to-dark-950"
        aria-hidden
      />

      {hasImage ? (
        <img
          src={currentSrc}
          alt={alt}
          referrerPolicy="no-referrer"
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={handleError}
          className={`${className} transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
          {...(priority ? { fetchpriority: 'high' } : {})}
          {...props}
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 p-3 text-center">
          <div className="w-9 h-9 rounded-lg bg-dark-800/90 border border-slate-700/70 flex items-center justify-center shadow">
            <Film className="w-4 h-4 text-brand-rose/70" />
          </div>
          <span className="text-[10px] font-semibold text-slate-300 line-clamp-2 leading-tight px-1">
            {alt}
          </span>
        </div>
      )}

      {/* Lightweight shimmer instead of the old spinner + retry counter */}
      {hasImage && !loaded && (
        <div className="absolute inset-0 bg-gradient-to-br from-dark-850 via-dark-900 to-dark-950" aria-hidden>
          <div className="absolute inset-y-0 -left-full w-[200%] bg-gradient-to-r from-transparent via-brand-rose/10 to-transparent animate-shimmer-wave" />
        </div>
      )}
    </div>
  );
};
