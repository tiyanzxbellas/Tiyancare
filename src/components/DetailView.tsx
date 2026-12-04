import React, { useState, useEffect, useCallback } from 'react';
import {
  X,
  Play,
  Download,
  Star,
  Clock,
  Eye,
  Share2,
  Bookmark,
  BookmarkCheck,
  RefreshCw,
  Sparkles,
  Layers,
  AlertCircle,
  FolderDown,
  Film,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { api } from '../services/api';
import { DetailData, EpisodeItem, DownloadGroup } from '../types/api';
import { ImageWithFallback } from './ImageWithFallback';
import { VideoPlayer } from './VideoPlayer';
import { cleanTitle } from '../utils/parser';
import { scrapeEmbedStreams, getLastScrapeError, ScrapedStream } from '../utils/scrapeEmbed';

/** Only real http(s) URLs count as a playable server. */
const isPlayableLink = (url: string | null | undefined): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url.trim());

/** Resolve with the first non-empty link list; empty when every source is empty. */
function firstNonEmptyLinks(sources: Promise<string[]>[]): Promise<string[]> {
  return new Promise((resolve) => {
    let pending = sources.length;
    if (pending === 0) {
      resolve([]);
      return;
    }
    sources.forEach((source) => {
      source
        .then((links) => {
          if (links.length > 0) resolve(links);
          else if (--pending === 0) resolve([]);
        })
        .catch(() => {
          if (--pending === 0) resolve([]);
        });
    });
  });
}

/** Normalise a stream URL so duplicates with http/https or trailing slashes collapse. */
const streamKey = (url: string): string =>
  url
    .trim()
    .toLowerCase()
    .replace(/^http:\/\//, 'https://')
    .replace(/\/+$/, '');

/** Append newly found stream URLs, keeping the existing order and avoiding duplicates. */
const mergeStreamLinks = (prev: string[], incoming: string[]): string[] => {
  const seen = new Set(prev.map(streamKey));
  const next = [...prev];

  incoming.forEach((link) => {
    const key = streamKey(link);
    if (!key || seen.has(key)) return;
    seen.add(key);
    next.push(link);
  });

  return next;
};

export const DetailView: React.FC = () => {
  const {
    activeDetailUrl,
    closeDetail,
    isBookmarked,
    toggleBookmark,
    addToHistory,
    openGenre,
    addToast,
  } = useApp();

  const [loading, setLoading] = useState<boolean>(true);
  const [detail, setDetail] = useState<DetailData | null>(null);
  const [activeEpisode, setActiveEpisode] = useState<EpisodeItem | null>(null);
  const [activeStreamIndex, setActiveStreamIndex] = useState<number>(0);
  const [synopsisExpanded, setSynopsisExpanded] = useState<boolean>(false);
  const [extracting, setExtracting] = useState<boolean>(false);
  const [extractedLinks, setExtractedLinks] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  /**
   * Read the live NekoPoi page from the user's browser and merge any embed
   * player found into the server list. This is the fallback that keeps working
   * when the public extraction API is blocked by the upstream host (403) or
   * when NekoPoi replaced the video/server links.
   */
  const tryLiveScrape = useCallback(
    async (pageUrl: string, force: boolean, title: string): Promise<ScrapedStream[]> => {
      const streams = await scrapeEmbedStreams(pageUrl, { force, title });
      if (streams.length > 0) {
        const urls = streams.map((stream) => stream.url);
        setExtractedLinks((prev) => mergeStreamLinks(prev, urls));
      }
      return streams;
    },
    []
  );

  /**
   * Silent background resolve: one immediate attempt plus one retry a few
   * seconds later (the first call can hit a cold proxy). The player only shows
   * a spinner meanwhile — no empty-state panel, no notifications.
   */
  const resolveQuietly = useCallback(
    async (pageUrl: string, title: string, skipFirstAttempt = false) => {
      // Silent background retries: the first answer can be slow or come from a
      // flaky CORS proxy, so keep trying a few times instead of leaving the
      // player empty until the user presses reload. Gaps are short because
      // each attempt already races the direct request against the proxies.
      for (let attempt = skipFirstAttempt ? 1 : 0; attempt < 5; attempt += 1) {
        const streams = await tryLiveScrape(pageUrl, attempt > 0, title).catch(
          () => [] as ScrapedStream[]
        );
        if (streams.length > 0) return streams;
        if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      return [] as ScrapedStream[];
    },
    [tryLiveScrape]
  );

  // Load detail whenever activeDetailUrl changes
  const loadDetail = useCallback(async (url: string) => {
    setLoading(true);
    setError(null);
    setExtractedLinks([]);

    // Stream discovery is the slow half, so kick it off the moment the URL is
    // known — the detail request (and the first-episode lookup for a series)
    // then runs beside it instead of in front of it.
    // Raw scrape (no state write): it can belong to a series whose episodes we
    // have not picked yet, so it is only used when the URL itself is playable.
    const earlyScrape = scrapeEmbedStreams(url).catch(() => [] as ScrapedStream[]);

    try {
      const data = await api.getDetail(url);
      setDetail(data);
      setActiveStreamIndex(0);

      // Standalone episode / post that already carries its servers.
      if (data.streamLinks?.some(isPlayableLink)) {
        addToHistory({
          title: cleanTitle(data.title) || data.title,
          link: data.url || url,
          image: data.image,
          episodeTitle: data.title,
        });
        return;
      }

      // Series page: episode 1 supplies the servers.
      const firstEp = data.episodes?.[0];
      if (firstEp) setActiveEpisode(firstEp);

      const targetUrl = firstEp?.link || data.url || url;
      const targetTitle = firstEp?.title || data.title || '';

      // Both routes are started now: the episode page's own server list and
      // the live scrape. Whichever answers first fills the player.
      const episodeDetail = firstEp
        ? api
            .getDetail(firstEp.link)
            .then((ep) => (ep.streamLinks || []).filter(isPlayableLink))
            .catch(() => [] as string[])
        : Promise.resolve([] as string[]);

      const episodeScrape = tryLiveScrape(targetUrl, false, targetTitle)
        .catch(() => [] as ScrapedStream[])
        .then((streams) => streams.map((stream) => stream.url));

      const sources: Promise<string[]>[] = [episodeDetail, episodeScrape];
      if (targetUrl === url) {
        sources.push(earlyScrape.then((streams) => streams.map((stream) => stream.url)));
      }

      // Never block rendering the page on this: the player shows its silent
      // loading state and swaps the video in as soon as a link lands.
      void firstNonEmptyLinks(sources).then((links) => {
        if (links.length > 0) {
          setExtractedLinks((prev) => mergeStreamLinks(prev, links));
          setActiveStreamIndex(0);
          return;
        }
        // Nothing playable yet (cold proxy): keep trying in the background.
        resolveQuietly(targetUrl, targetTitle, true).catch(() => {
          // Silent: nothing to play, the placeholder keeps spinning.
        });
      });
    } catch (err: any) {
      setError(err.message || 'Gagal memuat detail konten.');
    } finally {
      setLoading(false);
    }
  }, [addToHistory, addToast, resolveQuietly, tryLiveScrape]);

  useEffect(() => {
    if (activeDetailUrl) {
      loadDetail(activeDetailUrl);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activeDetailUrl, loadDetail]);

  if (!activeDetailUrl) return null;

  // Handle switching episode
  const handleSelectEpisode = async (ep: EpisodeItem) => {
    setActiveEpisode(ep);
    setLoading(true);
    // Server list belongs to the previous episode: drop it and scrape the new
    // one right away, in parallel with the episode detail request.
    setExtractedLinks([]);
    const scrapePromise = tryLiveScrape(ep.link, false, ep.title).catch(() => [] as ScrapedStream[]);
    try {
      const epData = await api.getDetail(ep.link);
      setDetail((prev) => {
        if (!prev) return epData;
        return {
          ...prev,
          streamLinks: epData.streamLinks || [],
          downloadLinks: epData.downloadLinks || [],
        };
      });
      setActiveStreamIndex(0);
      addToHistory({
        title: cleanTitle(detail?.title || ep.title),
        link: ep.link,
        image: epData.image || detail?.image || '',
        episodeTitle: ep.title,
      });
      addToast({
        type: 'info',
        title: 'Memuat Episode',
        message: ep.title,
      });

      if (!epData.streamLinks?.some(isPlayableLink)) {
        const scraped = await scrapePromise;
        if (scraped.length === 0) {
          resolveQuietly(ep.link, ep.title, true).catch(() => {
            // Silent fallback; the extract button stays available.
          });
        }
      }
    } catch (err: any) {
      addToast({
        type: 'error',
        title: 'Gagal Memuat Episode',
        message: err.message || 'Server episode tidak merespons.',
      });
    } finally {
      setLoading(false);
    }
  };

  // Video stream extraction tool trigger
  const handleStartExtract = async () => {
    const targetUrl = activeEpisode?.link || activeDetailUrl;
    if (!targetUrl) return;

    setExtracting(true);

    let scrapeReason: string | null = null;

    try {
      // 1) Ask NekoPoi's own JSON API (the endpoint its player uses) for the
      //    current stream list, directly from the user's browser. This bypasses
      //    the datacenter-IP block (403) and does not depend on the page markup.
      let liveStreams: ScrapedStream[] = [];
      try {
        liveStreams = await tryLiveScrape(targetUrl, true, detail?.title || '');
      } catch {
        liveStreams = [];
      }

      if (liveStreams.length === 0) {
        scrapeReason = getLastScrapeError();
      }

      // Stream found: the player swaps in silently, no toast/notification.
      if (liveStreams.length > 0) return;

      // 2) Nothing playable in the page markup — ask the extraction API as a
      //    second opinion (it may still work when NekoPoi/embed host allows it).

      const res = await api.startExtract(targetUrl);

      const apiEmbedLinks = res.embedLinks || [];

      if (apiEmbedLinks.length > 0) {
        setExtractedLinks((prev) => mergeStreamLinks(prev, apiEmbedLinks));
        return;
      }

      const reasonSuffix = scrapeReason ? ` Detail: ${scrapeReason}` : '';

      if (!res.jobId) {
        const message = `${res.message || 'Server ekstraksi tidak mengembalikan job.'} API NekoPoi juga tidak memberi link stream.${reasonSuffix}`;
        addToast({ type: 'error', title: 'Ekstraksi Gagal', message });
        return;
      }

      // Poll until the worker finishes (the API can take a while) or times out.
      const deadline = Date.now() + 40000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 2500));

        const jobRes = await api.getJobById(res.jobId);
        const links = jobRes.job?.embedLinks || [];

        if (links.length > 0) {
          setExtractedLinks((prev) => mergeStreamLinks(prev, links));
          return;
        }

        if (jobRes.job?.status === 'failed') {
          const reason = jobRes.job.error || jobRes.message;
          const message = reason
            ? `Server scraper menolak permintaan (${reason}) dan API NekoPoi tidak mengembalikan link stream.${reasonSuffix} Coba "Scrape Ulang", atau buka halaman NekoPoi langsung (beberapa server butuh VPN).`
            : `Server scraper gagal mengekstrak video ini dan API NekoPoi tidak mengembalikan link stream.${reasonSuffix} Coba "Scrape Ulang" atau buka halaman NekoPoi langsung.`;
          addToast({ type: 'error', title: 'Ekstraksi Gagal', message });
          return;
        }
      }

      const timeoutMessage = `API NekoPoi tidak mengembalikan link stream dan server ekstraksi tidak mengirim hasil setelah 40 detik.${reasonSuffix} Coba "Scrape Ulang" nanti atau buka halaman NekoPoi langsung.`;
      addToast({ type: 'error', title: 'Ekstraksi Timeout', message: timeoutMessage });
    } catch (err: any) {
      const message =
        err?.message ||
        'Gagal membaca halaman NekoPoi dan tidak dapat menghubungi server ekstraksi. Periksa koneksi lalu coba lagi.';
      addToast({
        type: 'error',
        title: 'Ekstraksi Gagal',
        message,
      });
    } finally {
      setExtracting(false);
    }
  };

  const handleShare = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      addToast({
        type: 'success',
        title: 'Tautan Disalin!',
        message: 'Link halaman telah disalin ke clipboard.',
      });
    }
  };

  // Combine native streams and newly extracted streams
  const nativeStreams = (detail?.streamLinks || []).filter(isPlayableLink);
  const allStreams = [
    ...nativeStreams,
    ...extractedLinks.filter(
      (link) => isPlayableLink(link) && !nativeStreams.some((native) => streamKey(native) === streamKey(link))
    ),
  ];

  // Keep the player pointed at a real server even if the index went stale.
  const safeStreamIndex = allStreams[activeStreamIndex] ? activeStreamIndex : 0;
  const currentStreamUrl = allStreams[safeStreamIndex] || null;
  const displayTitle = cleanTitle(detail?.title || '');
  const bookmarked = isBookmarked(detail?.url || activeDetailUrl);

  return (
    <div className="relative w-full min-h-screen pb-24 animate-fade-in">
      {/* Top Header Navigation Bar */}
      <div className="sticky top-0 z-30 flex items-center justify-between px-4 py-3 bg-dark-950/90 backdrop-blur-md border-b border-slate-800">
        <button
          onClick={closeDetail}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-dark-850 hover:bg-dark-800 text-slate-300 hover:text-white border border-slate-700 transition-colors text-sm font-semibold"
        >
          <X className="w-4 h-4" />
          <span>Kembali / Tutup</span>
        </button>

        <div className="flex items-center gap-2">
          {/* Share */}
          <button
            onClick={handleShare}
            className="p-2 rounded-lg bg-dark-850 hover:bg-dark-800 text-slate-300 hover:text-white border border-slate-700 transition-colors"
            title="Bagikan"
          >
            <Share2 className="w-4 h-4" />
          </button>

          {/* Bookmark */}
          {detail && (
            <button
              onClick={() =>
                toggleBookmark({
                  title: displayTitle || detail.title,
                  link: detail.url || activeDetailUrl,
                  image: detail.image,
                  genres: detail.details?.genre?.split(',').map((g) => g.trim()),
                  description: detail.synopsis || undefined,
                })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold border transition-all ${
                bookmarked
                  ? 'bg-brand-rose text-white border-brand-rose'
                  : 'bg-dark-850 text-slate-300 hover:text-white border-slate-700 hover:bg-dark-800'
              }`}
            >
              {bookmarked ? (
                <>
                  <BookmarkCheck className="w-4 h-4 fill-white" />
                  <span className="hidden sm:inline">Tersimpan</span>
                </>
              ) : (
                <>
                  <Bookmark className="w-4 h-4" />
                  <span className="hidden sm:inline">Simpan</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Loading state */}
      {loading && !detail && (
        <div className="flex flex-col items-center justify-center py-32 text-center space-y-4">
          <div className="w-14 h-14 rounded-full border-4 border-brand-rose border-t-transparent animate-spin" />
          <p className="text-slate-300 font-medium">Memuat data video & server stream...</p>
        </div>
      )}

      {/* Error state */}
      {error && !detail && (
        <div className="max-w-2xl mx-auto my-12 p-6 rounded-2xl bg-rose-950/40 border border-rose-800 text-center space-y-3">
          <AlertCircle className="w-12 h-12 text-rose-500 mx-auto" />
          <h3 className="text-lg font-bold text-white">Gagal Memuat Halaman</h3>
          <p className="text-sm text-slate-300">{error}</p>
          <button
            onClick={() => loadDetail(activeDetailUrl)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-rose text-white font-semibold text-sm hover:bg-brand-rose/90 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Coba Lagi
          </button>
        </div>
      )}

      {/* Content Body */}
      {detail && (
        <div className="max-w-7xl mx-auto px-1 sm:px-4 lg:px-8 pt-2 sm:pt-4 space-y-6">
          {/* Main Video Streaming Area (Rentang Penuh / 16:9 Melebar) */}
          <div className="w-full">
            <VideoPlayer
              streamUrl={currentStreamUrl}
              title={displayTitle || detail.title}
              poster={detail.image}
              allStreams={allStreams}
              activeStreamIndex={safeStreamIndex}
              onSelectStream={(idx) => setActiveStreamIndex(idx)}
              onExtractStream={handleStartExtract}
              isExtracting={extracting}
            />
          </div>

          {/* Episode List Section (if available) */}
          {detail.episodes && detail.episodes.length > 0 && (
            <div className="bg-dark-900 rounded-2xl p-4 sm:p-6 border border-slate-800 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Layers className="w-5 h-5 text-brand-pink" />
                  <h3 className="text-base sm:text-lg font-bold text-white">
                    Daftar Episode ({detail.episodes.length})
                  </h3>
                </div>
                {activeEpisode && (
                  <span className="text-xs text-brand-cyan bg-brand-cyan/10 px-2.5 py-1 rounded-full border border-brand-cyan/30">
                    Memutar: {activeEpisode.title}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2.5 max-h-80 overflow-y-auto pr-1">
                {detail.episodes.map((ep, idx) => {
                  const isCurrent = activeEpisode?.link === ep.link;
                  return (
                    <button
                      key={ep.link + idx}
                      onClick={() => handleSelectEpisode(ep)}
                      className={`flex items-start gap-3 p-3 rounded-xl border text-left transition-all ${
                        isCurrent
                          ? 'bg-brand-rose/15 border-brand-rose text-white shadow-md'
                          : 'bg-dark-850/80 hover:bg-dark-800 border-slate-800 text-slate-300 hover:text-white hover:border-slate-700'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                          isCurrent
                            ? 'bg-brand-rose text-white shadow-md shadow-brand-rose/40'
                            : 'bg-dark-800 text-slate-400'
                        }`}
                      >
                        {isCurrent ? <Play className="w-4 h-4 fill-white" /> : idx + 1}
                      </div>

                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold line-clamp-2 leading-tight">
                          {cleanTitle(ep.title) || ep.title}
                        </p>
                        {ep.date && (
                          <span className="text-[10px] text-slate-500 mt-1 block">{ep.date}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Download Links Section (if available) */}
          {detail.downloadLinks && detail.downloadLinks.length > 0 && (
            <div className="bg-dark-900 rounded-2xl p-4 sm:p-6 border border-slate-800 shadow-xl space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FolderDown className="w-5 h-5 text-brand-cyan" />
                  <h3 className="text-base sm:text-lg font-bold text-white">Tautan Unduhan & Streaming Alternatif</h3>
                </div>
                <span className="text-xs text-slate-400">Pilih kualitas / mirror unduhan</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {detail.downloadLinks.map((group, idx) => (
                  <div
                    key={idx}
                    className="p-4 rounded-xl bg-dark-850/70 border border-slate-800 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-brand-pink bg-brand-pink/10 px-2.5 py-1 rounded-md border border-brand-pink/30">
                        {group.resolution || `Kualitas ${idx + 1}`}
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-2 pt-1">
                      {group.links.map((linkItem, lIdx) => (
                        <a
                          key={lIdx}
                          href={linkItem.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-dark-800 hover:bg-brand-rose hover:text-white text-slate-200 text-xs font-medium border border-slate-700 hover:border-brand-rose transition-all group"
                        >
                          <Download className="w-3.5 h-3.5 group-hover:translate-y-0.5 transition-transform" />
                          <span>{linkItem.provider}</span>
                        </a>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Metadata & Synopsis Details Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left Column: Poster & Quick Specs */}
            <div className="lg:col-span-1 space-y-4">
              <div className="w-full aspect-[2/3] max-w-xs mx-auto rounded-2xl overflow-hidden shadow-2xl border border-slate-800">
                <ImageWithFallback
                  src={detail.image}
                  alt={displayTitle || detail.title}
                  requestWidth={600}
                  containerClassName="w-full h-full"
                  className="w-full h-full object-cover"
                />
              </div>

              {/* Quick specs table */}
              <div className="p-4 rounded-2xl bg-dark-900 border border-slate-800 space-y-2.5 text-xs">
                {detail.views && (
                  <div className="flex items-center justify-between py-1 border-b border-slate-800/80">
                    <span className="text-slate-400 flex items-center gap-1.5">
                      <Eye className="w-3.5 h-3.5 text-slate-400" /> Dilihat:
                    </span>
                    <span className="font-semibold text-slate-200">{detail.views}</span>
                  </div>
                )}

                {detail.details &&
                  Object.entries(detail.details).map(([key, value]) => {
                    if (key.toLowerCase() === 'genre') return null; // rendered separately
                    return (
                      <div
                        key={key}
                        className="flex items-start justify-between py-1 border-b border-slate-800/80 gap-3"
                      >
                        <span className="text-slate-400 capitalize whitespace-nowrap">{key}:</span>
                        <span className="font-semibold text-slate-200 text-right">{value}</span>
                      </div>
                    );
                  })}
              </div>
            </div>

            {/* Right Column: Title, Genres, Synopsis */}
            <div className="lg:col-span-2 space-y-6">
              <div className="space-y-3">
                <h1 className="text-xl sm:text-2xl md:text-3xl font-extrabold text-white leading-tight">
                  {displayTitle || detail.title}
                </h1>

                {/* Genre chips */}
                {detail.details?.genre && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {detail.details.genre.split(',').map((g) => {
                      const cleanG = g.trim();
                      return (
                        <button
                          key={cleanG}
                          onClick={() =>
                            openGenre({
                              name: cleanG,
                              link: `https://nekopoi.care/genres/${cleanG.toLowerCase().replace(/\s+/g, '-')}/`,
                            })
                          }
                          className="px-3 py-1 rounded-lg text-xs font-semibold bg-dark-850 hover:bg-brand-rose/20 text-slate-300 hover:text-brand-rose border border-slate-700 hover:border-brand-rose/50 transition-all"
                        >
                          {cleanG}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Synopsis Box */}
              {detail.synopsis && (
                <div className="p-5 rounded-2xl bg-dark-900 border border-slate-800 space-y-3">
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-brand-pink" />
                    Sinopsis Cerita
                  </h3>
                  <p
                    className={`text-slate-300 text-sm leading-relaxed transition-all ${
                      !synopsisExpanded ? 'line-clamp-4' : ''
                    }`}
                  >
                    {detail.synopsis}
                  </p>
                  {detail.synopsis.length > 200 && (
                    <button
                      onClick={() => setSynopsisExpanded(!synopsisExpanded)}
                      className="text-xs font-bold text-brand-pink hover:text-brand-rose transition-colors"
                    >
                      {synopsisExpanded ? 'Sembunyikan' : 'Baca Selengkapnya...'}
                    </button>
                  )}
                </div>
              )}

            </div>
          </div>
        </div>
      )}
    </div>
  );
};
