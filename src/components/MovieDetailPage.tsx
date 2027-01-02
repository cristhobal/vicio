"use client"

import { useState, useMemo, useEffect, useCallback, useRef, useSyncExternalStore } from "react"
import TvDetail from "@/components/TvDetail"
import { isTV } from "@/lib/tv"
import { aimedAt } from "@/lib/video-ahead"

const noSubscribe = () => () => {}
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Card } from "@/components/ui/card"
import EpisodeCard from "@/components/EpisodeCard"
import { CastRow, CreditCards, RelatedRow, ScreenshotsRow, TitleBadges } from "@/components/TitleSections"
import ImageFlipViewer from "@/components/ImageFlipViewer"
import { VicioMark } from "@/components/VicioLogo"

import {
  posterUrl,
  backdropUrl,
  getGenreGradient,
  isPlayableMovie,
  tmdbMediaType,
} from "@/lib/data"
import type { Movie } from "@/lib/data"
import { castOf, creditCardsOf, durationOf, originalTitleOf } from "@/lib/title-facts"
import { reveal } from "@/lib/reveal"
import { actorsAhead, artworkBudget, isHere } from "@/lib/library-ahead"
import { fetchCreativeCredits, recallCreativeCredits, fetchTvEpisodeGroupSeasons, fetchTvSeasonEpisodes } from "@/lib/tmdb"
import type { TMDbEpisodeGroupSeason } from "@/lib/tmdb"
import { preloadActors } from "@/lib/tv-preload"
import { useI18n } from "@/i18n/I18nProvider"
import { translateGenre } from "@/i18n/translations"
import { useWatchState } from "@/lib/use-watch-state"
import {
  ChevronLeft,
  Play,
} from "lucide-react"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
function hasEastAsianScript(value: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/u.test(value)
}

function isSeasonReleased(airDate: string | null | undefined): boolean {
  // TMDb creates a season entry (sometimes with a placeholder episode_count)
  // as soon as a renewal is announced, well before any episode has aired.
  // Only count seasons that have actually started airing.
  if (!airDate) return false
  const parsed = Date.parse(airDate)
  if (Number.isNaN(parsed)) return false
  return parsed <= Date.now()
}

function isGenericSeasonTitle(value: string, season: number): boolean {
  const normalized = value.trim().toLowerCase()
  return normalized === `season ${season}`
    || normalized === `saison ${season}`
    || normalized === `temporada ${season}`
    || normalized === `serie ${season}`
    || normalized === String(season)
}

function localizedSeasonTitle(
  title: string | undefined,
  season: number,
  lang: string,
  fallback: string
): string {
  const cleanTitle = title?.trim()
  if (!cleanTitle || isGenericSeasonTitle(cleanTitle, season)) return fallback

  const languageUsesEastAsianScript = lang === "zh"
  if (!languageUsesEastAsianScript && hasEastAsianScript(cleanTitle)) return fallback

  return `${fallback} - ${cleanTitle}`
}

interface MovieDetailPageProps {
  movie: Movie
  related: Movie[]
  onBack: () => void
  onPlay: (movie: Movie) => void
  onMovieClick: (movie: Movie) => void
  onActorClick?: (id: number, name: string) => void
}

/** What is already here (tv-preload.ts, library-ahead.ts), so the page opens complete. */
function preloadedCredits(movie: Movie, lang: Parameters<typeof recallCreativeCredits>[2]) {
  return movie.tmdbId ? recallCreativeCredits(movie.tmdbId, tmdbMediaType(movie), lang) : null
}

/**
 * The backdrop at the size that is already here — a small one, if it isn't — and the better
 * ones in its place as they come: the original only on a screen that can tell it apart.
 */
function useBackdrop(path: string | null): string | null {
  const [better, setBetter] = useState<{ path: string | null; src: string } | null>(null)
  const page = backdropUrl(path, "w1280")
  useEffect(() => {
    if (!page || isTV()) return
    let cancelled = false
    const image = new Image()
    const show = async (src: string | null) => {
      if (!src || cancelled) return
      image.src = src
      await image.decode()
      if (!cancelled) setBetter({ path, src })
    }
    const across = Math.max(window.innerWidth, window.innerHeight * 0.6 * (16 / 9)) * window.devicePixelRatio
    const original = across > 1280 && artworkBudget() === "all" ? backdropUrl(path, "original") : null
    void show(page).catch(() => {}).then(() => show(original)).catch(() => {})
    return () => {
      cancelled = true
      // Megabytes, the original: not to go on arriving under the film.
      image.src = ""
    }
  }, [path, page])
  if (!page || isTV()) return page
  return better?.path === path ? better.src : isHere(page) ? page : backdropUrl(path, "w300")
}

export default function MovieDetailPage({
  movie,
  related,
  onBack,
  onPlay,
  onMovieClick,
  onActorClick,
}: MovieDetailPageProps) {
  const [imgLoaded, setImgLoaded] = useState(false)
  const { lang, t } = useI18n()
  // VICIO TV app: the same data, laid out for the TV (TvDetail).
  const tv = useSyncExternalStore(noSubscribe, isTV, () => false)
  const [selectedSeason, setSelectedSeason] = useState(1)
  const [creativeCredits, setCreativeCredits] = useState(() => preloadedCredits(movie, lang))
  const [cast, setCast] = useState(() => castOf(creativeCredits))
  const [tmdbEpisodesBySeason, setTmdbEpisodesBySeason] = useState<Record<number, Movie[]>>({})
  const [tmdbEpisodeGroupSeasons, setTmdbEpisodeGroupSeasons] = useState<{ season: number; title: string; episodes: Movie[] }[]>([])
  const [tmdbEpisodesLoading, setTmdbEpisodesLoading] = useState(false)
  const [castReady, setCastReady] = useState(Boolean(creativeCredits))
  const seasonTriggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setSelectedSeason(1)
  }, [movie.id])

  useEffect(() => {
    const known = preloadedCredits(movie, lang)
    setCastReady(Boolean(known))
    setCast(castOf(known))
    setCreativeCredits(known)
    setTmdbEpisodesBySeason((seasons) => (Object.keys(seasons).length > 0 ? {} : seasons))
    setTmdbEpisodeGroupSeasons((seasons) => (seasons.length > 0 ? [] : seasons))
    if (!movie.tmdbId || known) return
    let cancelled = false
    const tmdbType = tmdbMediaType(movie)
    fetchCreativeCredits(movie.tmdbId, tmdbType, lang).then((data) => {
      if (cancelled) return
      setCast(castOf(data))
      setCreativeCredits(data)
      // One rAF so the DOM node exists before we trigger the CSS animation
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!cancelled) setCastReady(true)
        })
      })
    })
    return () => {
      cancelled = true
    }
  }, [movie.tmdbId, movie.type, lang])

  // The pages of the actors shown here, ready before anyone gets to them.
  useEffect(() => {
    if (cast.length > 0) return tv ? preloadActors(cast, lang) : actorsAhead(cast, lang)
  }, [tv, cast, lang])

  const tmdbSeasonList = useMemo(
    () => {
      const detailSeasons = (creativeCredits?.detail?.seasons || [])
        .filter((season) => season.season_number > 0 && season.episode_count > 0 && isSeasonReleased(season.air_date))
        .map((season) => ({
          season: season.season_number,
          title: season.name,
          episodes: tmdbEpisodesBySeason[season.season_number] || [],
        }))

      if (detailSeasons.length > 0) return detailSeasons

      const seasonCount = creativeCredits?.detail?.number_of_seasons || movie.seasons || 0
      return Array.from({ length: seasonCount }, (_, index) => {
        const season = index + 1
        return {
          season,
          title: `${t("common.season")} ${season}`,
          episodes: tmdbEpisodesBySeason[season] || [],
        }
      })
    },
    [creativeCredits?.detail?.seasons, creativeCredits?.detail?.number_of_seasons, movie.seasons, movie.type, tmdbEpisodesBySeason, t]
  )

  const activeSeasonList = tmdbEpisodeGroupSeasons.length > 0
    ? tmdbEpisodeGroupSeasons
    : movie.seasonList?.length
      ? movie.seasonList
      : tmdbSeasonList
  const activeSeriesEpisodes = movie.seriesEpisodes?.length
    ? movie.seriesEpisodes
    : (activeSeasonList.find((season) => season.season === selectedSeason)?.episodes || [])
  const hasMultipleSeasons = (activeSeasonList?.length || 0) > 1
  const selectedSeasonMeta = activeSeasonList.find((season) => season.season === selectedSeason)
  const seasonOptionLabel = useCallback((season: { season: number; title?: string }) => {
    const fallback = `${t("common.season")} ${season.season}`
    return localizedSeasonTitle(season.title, season.season, lang, fallback)
  }, [lang, t])

  const filteredEpisodes = useMemo(() => {
    if (!activeSeriesEpisodes) return activeSeriesEpisodes
    if (!hasMultipleSeasons) return activeSeriesEpisodes
    return activeSeriesEpisodes.filter((ep) => (ep.seasonNumber || 1) === selectedSeason)
  }, [activeSeriesEpisodes, selectedSeason, hasMultipleSeasons])
  const visibleEpisodes = filteredEpisodes || activeSeriesEpisodes || []

  useEffect(() => {
    const firstSeason = activeSeasonList?.[0]?.season
    if (firstSeason && !activeSeasonList.some((season) => season.season === selectedSeason)) {
      setSelectedSeason(firstSeason)
    }
  }, [activeSeasonList, selectedSeason])

  const cleanEpisodeName = useCallback((name: string, epNum: number): string => {
    const fallback = `${t("player.episode", { episode: epNum })}`
    if (!name) return fallback
    // Strip leading patterns like "1. ", "E1 - ", "Episode 1: ", "Ep 1 - " etc.
    const cleaned = name
      .replace(new RegExp(`^\\s*E?${epNum}\\s*[\\.:\\-–]\\s*`, "i"), "")
      .replace(new RegExp(`^Episode\\s+${epNum}\\s*[\\.:\\-–]\\s*`, "i"), "")
      .replace(new RegExp(`^Ep\\.?\\s+${epNum}\\s*[\\.:\\-–]\\s*`, "i"), "")
      .trim()
    return cleaned || name
  }, [t])

  // Episode-group seasons keep TMDB's absolute episode numbers (a 28-episode
  // "season 1" split in two makes season 2 start at E15), so number them by their
  // position inside the season instead: season 2 starts at E01.
  const mapTmdbEpisodes = useCallback((episodes: TMDbEpisodeGroupSeason["episodes"], seasonNumber: number): Movie[] =>
    episodes.map((episode, index) => {
      const episodeNumber = index + 1
      const cleanName = cleanEpisodeName(cleanEpisodeName(episode.name, episode.episode_number), episodeNumber)
      return {
        ...movie,
        id: `${movie.id}-season-${seasonNumber}-episode-${episodeNumber}`,
        title: cleanName,
        description: episode.overview || "",
        longDescription: episode.overview || "",
        duration: episode.runtime ? `${episode.runtime}m` : movie.duration,
        durationSeconds: episode.runtime ? episode.runtime * 60 : undefined,
        rating: Math.round((episode.vote_average || 0) * 10) / 10,
        posterPath: episode.still_path || movie.posterPath,
        backdropPath: episode.still_path || movie.backdropPath,
        episodeNumber,
        seasonNumber,
        stillPath: episode.still_path,
        episodeTitle: cleanName,
        episodeSynopsis: episode.overview || "",
        seriesTitle: movie.title,
      }
    }), [movie, cleanEpisodeName])

  useEffect(() => {
    if ((movie.type !== "series" && movie.type !== "anime") || movie.seriesEpisodes?.length || movie.tmdbId <= 0) return
    if (!creativeCredits?.detail || tmdbEpisodeGroupSeasons.length > 0) return

    let cancelled = false
    const detailSeasons = (creativeCredits.detail.seasons || [])
      .filter((season) => season.season_number > 0 && season.episode_count > 0)

    fetchTvEpisodeGroupSeasons(
      movie.tmdbId,
      creativeCredits.detail.number_of_episodes || movie.episodes || 0,
      detailSeasons.length,
      lang,
      Object.fromEntries(detailSeasons.map((season) => [season.season_number, season.name]))
    ).then((groupSeasons) => {
      if (cancelled || groupSeasons.length === 0) return
      setTmdbEpisodeGroupSeasons(
        groupSeasons.map((season) => ({
          season: season.season,
          title: season.title,
          episodes: mapTmdbEpisodes(season.episodes, season.season),
        }))
      )
      setSelectedSeason(groupSeasons[0].season)
    })

    return () => {
      cancelled = true
    }
  }, [creativeCredits?.detail, mapTmdbEpisodes, movie.episodes, movie.seriesEpisodes?.length, movie.tmdbId, movie.type, tmdbEpisodeGroupSeasons.length])

  useEffect(() => {
    if ((movie.type !== "series" && movie.type !== "anime") || movie.seriesEpisodes?.length || movie.tmdbId <= 0) return
    if (tmdbEpisodeGroupSeasons.length > 0) return
    const seasonNumber = selectedSeason || tmdbSeasonList[0]?.season || 1
    if (!seasonNumber || tmdbEpisodesBySeason[seasonNumber]) return

    let cancelled = false
    setTmdbEpisodesLoading(true)
    fetchTvSeasonEpisodes(movie.tmdbId, seasonNumber, lang)
      .then((episodes) => {
        if (cancelled) return
        const mappedEpisodes = mapTmdbEpisodes(episodes, seasonNumber)
        setTmdbEpisodesBySeason((previous) => ({
          ...previous,
          [seasonNumber]: mappedEpisodes,
        }))
      })
      .finally(() => {
        if (!cancelled) setTmdbEpisodesLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [mapTmdbEpisodes, movie.seriesEpisodes?.length, movie.tmdbId, movie.type, selectedSeason, tmdbEpisodeGroupSeasons.length, tmdbEpisodesBySeason, tmdbSeasonList, lang])

  const bgSrc = useBackdrop(movie.backdropPath)
  const posterSrc = posterUrl(movie.posterPath, "w500")
  const isLocalPlayback = movie.trailerUrl?.startsWith("/api/local-video/") ?? false
  // In local dev mode, a title reached from outside the library (e.g. a filmography
  // credit) is informational only — never offer to "play" a YouTube trailer for it,
  // only an actual local file counts as playable. Production/TMDB mode keeps the
  // trailer fallback as-is.
  const detailMovie = creativeCredits?.trailerUrl && !isLocalPlayback && !import.meta.env.DEV && !__VICIO_LOCAL__
    ? { ...movie, trailerUrl: creativeCredits.trailerUrl }
    : movie
  const canPlay = isPlayableMovie(detailMovie)
  const watchState = useWatchState(detailMovie.id)
  // Pressing Play finds the film already looked up, and its disk awake.
  const playUrl = canPlay ? detailMovie.trailerUrl : undefined
  useEffect(() => aimedAt(playUrl), [playUrl])
  const originalTitle = originalTitleOf(movie, movie.title, creativeCredits)
  const visibleDuration = durationOf(movie, creativeCredits)
  const creativeCards = useMemo(() => creditCardsOf(creativeCredits, movie.type, t), [creativeCredits, movie.type, t])

  if (tv) {
    return (
      <TvDetail
        movie={movie}
        playMovie={detailMovie}
        canPlay={canPlay}
        originalTitle={originalTitle}
        duration={visibleDuration}
        credits={creativeCards.map((card) => ({ title: card.title, items: card.items }))}
        seasons={(movie.type === "series" || movie.type === "anime" || tmdbMediaType(movie) === "tv")
          ? activeSeasonList.map((season) => ({ season: season.season, label: seasonOptionLabel(season) }))
          : []}
        selectedSeason={selectedSeason}
        onSeasonChange={setSelectedSeason}
        episodes={movie.type === "movie" && tmdbMediaType(movie) !== "tv" ? [] : visibleEpisodes}
        episodesLoading={tmdbEpisodesLoading}
        cast={cast}
        related={related}
        relatedTitle={movie.type === "movie" ? t("details.related") : movie.type === "anime" ? t("details.similarAnime") : t("details.similarSeries")}
        onPlay={onPlay}
        onMovieClick={onMovieClick}
        onActorClick={onActorClick}
      />
    )
  }

  return (
    <div className="min-h-screen bg-black">
      {/* Back button */}
      <div className="fixed top-0 right-0 left-0 z-40 bg-gradient-to-b from-black/80 to-transparent py-3 pl-3 animate-fade-in sm:py-4 sm:pl-4 lg:pl-6">
        <Button
          variant="ghost"
          size="icon"
          className="size-9 text-white transition-all hover:scale-110 hover:bg-white/10 active:scale-95 sm:size-10"
          onClick={onBack}
        >
          <ChevronLeft className="size-5 sm:size-6" />
        </Button>
      </div>

      {/* Hero backdrop section */}
      <section className="full-bleed relative overflow-hidden">
        {/* The artwork: on a phone a picture on top, sharp, that the cover and the title
            overlap; wider, behind everything. */}
        <div className="absolute inset-x-0 top-0 h-[64vw] overflow-hidden sm:inset-0 sm:h-auto">
          {bgSrc || posterSrc ? (
            <img
              src={(bgSrc || posterSrc)!}
              alt=""
              className={`h-full w-full object-cover object-top will-change-transform ${
                imgLoaded ? `animate-ken-burns ${bgSrc ? "sm:opacity-40" : "opacity-60 sm:opacity-30"}` : "opacity-0"
              }`}
              style={{ transition: imgLoaded ? undefined : "opacity 1s ease" }}
              onLoad={() => setImgLoaded(true)}
            />
          ) : (
            <div className={`h-full w-full bg-gradient-to-b ${getGenreGradient(movie.genre)} opacity-60`} />
          )}
          {/* Into the page's background, for the text over it */}
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/20 via-45% to-transparent sm:via-black/60 sm:via-50%" />
          {/* Top gradient — always dark so the back button is always readable */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/70 to-transparent" />
          <div className="absolute inset-y-0 left-0 hidden w-3/4 bg-gradient-to-r from-black/80 via-black/30 to-transparent sm:block lg:w-1/2" />
        </div>

        {/* Content */}
        <div className="content-container relative z-10 pt-[calc(64vw-6rem)] sm:pt-24">
          <div className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-5 pb-6 sm:grid-rows-[1fr_auto] sm:gap-x-6 sm:gap-y-4 sm:pb-10 lg:pb-14">
            <div className="w-[7.5rem] self-end animate-fade-up stagger-1 sm:row-span-2 sm:w-44 md:w-52 lg:w-56">
              {posterSrc ? (
                <ImageFlipViewer
                  src={posterSrc}
                  alt={movie.title}
                  wrapperClassName="aspect-[2/3] w-full overflow-hidden rounded-xl bg-neutral-900 shadow-2xl"
                  imgClassName="h-full w-full object-cover"
                  expandLabel={t("details.expandCover", { title: movie.title })}
                  closeLabel={t("details.closeCover")}
                />
              ) : (
                // No cover anywhere: the logo in its place, not a gap.
                <div className={`flex aspect-[2/3] w-full items-center justify-center rounded-xl bg-neutral-900 bg-gradient-to-b shadow-2xl ${getGenreGradient(movie.genre)}`}>
                  <VicioMark className="h-1/4 w-auto text-white/30" />
                </div>
              )}
            </div>

            <div className="flex min-w-0 flex-col gap-2 self-end sm:gap-4">
              <div className="animate-fade-up stagger-2">
                <h1 className="max-w-full text-[1.65rem] leading-[1.1] font-bold tracking-tight text-balance text-white drop-shadow-lg sm:max-w-3xl sm:text-3xl md:text-4xl lg:text-5xl">
                  {movie.title}
                </h1>
                {originalTitle && (
                  <p className="mt-1 max-w-full text-sm font-medium text-neutral-400 sm:max-w-3xl sm:text-base">
                    {originalTitle}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-neutral-400 animate-fade-up stagger-3 sm:gap-3 sm:text-sm">
                <span className="text-white/80">{movie.year}</span>
                <span className="h-3.5 w-px bg-neutral-700 sm:h-4" />
                <span>{visibleDuration ?? t("common.noAvailable")}</span>
                {movie.quality && (
                  <>
                    <span className="h-3.5 w-px bg-neutral-700 sm:h-4" />
                    <span>{movie.quality}</span>
                  </>
                )}
                <span className="hidden h-4 w-px bg-neutral-700 sm:block" />
                {/* On a phone, on a line of its own. */}
                <span className="w-full min-w-0 break-words text-neutral-500 sm:w-auto">{translateGenre(movie.genre, lang)}</span>
              </div>
            </div>

            <div className="col-span-2 flex min-w-0 flex-col gap-4 sm:col-span-1">
              <p className="max-w-full text-sm leading-relaxed text-neutral-300 animate-fade-up stagger-5 sm:line-clamp-3 sm:max-w-2xl sm:text-neutral-400 md:text-base lg:line-clamp-none">
                {movie.longDescription}
              </p>
              <div className="min-h-[4.75rem] w-full animate-fade-up stagger-5 sm:min-h-[5.5rem]">
                <CreditCards cards={creativeCards} />
              </div>
              {canPlay && (
                // On a phone, right under the cover.
                <Button
                  size="default"
                  className="order-first h-12 w-full gap-2 border-0 bg-white text-base text-black transition-all duration-300 animate-fade-up stagger-4 hover:bg-neutral-200 active:scale-[0.98] sm:order-none sm:h-11 sm:w-fit sm:px-6 sm:hover:scale-105 sm:active:scale-95"
                  onClick={() => onPlay(detailMovie)}
                >
                  <Play className="size-5 fill-black" />
                  {watchState.inProgress ? t("common.resume") : t("common.play")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Tags section */}
      <section className="content-container pb-5 animate-fade-up stagger-7 sm:pb-6">
        <TitleBadges movie={movie} />
      </section>

      {/* Episodes */}
      {((activeSeriesEpisodes && activeSeriesEpisodes.length > 0) || tmdbEpisodesLoading) && (
        <section className="content-container pb-8 sm:pb-10">
          <div ref={reveal} className="reveal mb-4 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <h2 className="text-lg font-semibold text-white">{t("details.episodes")}</h2>
              {hasMultipleSeasons && (
                <Select
                  value={String(selectedSeason)}
                  onValueChange={(value) => setSelectedSeason(Number(value))}
                >
                  <SelectTrigger
                    ref={seasonTriggerRef}
                    size="sm"
                    className="h-auto gap-1.5 rounded-sm border-neutral-700 bg-neutral-900 px-2.5 py-1 text-xs text-neutral-300 hover:border-neutral-600 focus-visible:border-neutral-500 focus-visible:ring-0 data-[state=open]:border-neutral-500 [&_svg]:size-3 [&_svg]:opacity-100"
                  >
                    <SelectValue>
                      {selectedSeasonMeta ? seasonOptionLabel(selectedSeasonMeta) : `${t("common.season")} ${selectedSeason}`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent
                    align="start"
                    className="min-w-40 border-neutral-800 bg-neutral-950 text-neutral-300"
                    onCloseAutoFocus={(event) => {
                      // Radix restores focus to the trigger on close, and the
                      // browser's default focus() call scrolls it into view.
                      // Restore focus manually without moving the scroll position.
                      event.preventDefault()
                      seasonTriggerRef.current?.focus({ preventScroll: true })
                    }}
                  >
                    {activeSeasonList!.map((s) => (
                      <SelectItem
                        key={s.season}
                        value={String(s.season)}
                        className="text-xs focus:bg-neutral-800 focus:text-white [&_svg]:text-white"
                      >
                        {seasonOptionLabel(s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
            <span className="text-xs text-neutral-500">
              {visibleEpisodes.length} {t("common.episodes")}
            </span>
          </div>
          <div className="responsive-episode-grid">
            {tmdbEpisodesLoading && visibleEpisodes.length === 0
              ? Array.from({ length: 6 }).map((_, index) => (
                  <Card
                    key={`episode-loading-${index}`}
                    size="sm"
                    className="border border-neutral-800 bg-neutral-900/50"
                  >
                    <div className="flex gap-3 p-3">
                      <Skeleton className="h-24 w-16 shrink-0 bg-neutral-800" />
                      <div className="min-w-0 flex-1 space-y-2">
                        <Skeleton className="h-4 w-2/3 bg-neutral-800" />
                        <Skeleton className="h-3 w-20 bg-neutral-800" />
                        <Skeleton className="h-12 bg-neutral-800/80" />
                      </div>
                    </div>
                  </Card>
                ))
              : visibleEpisodes.map((episode, index) => (
                  <EpisodeCard
                    key={episode.id}
                    episode={episode}
                    movie={movie}
                    onPlay={onPlay}
                    onClick={onMovieClick}
                    index={index}
                  />
                ))}
          </div>
        </section>
      )}
      <ScreenshotsRow movie={movie} />
      <CastRow cast={cast} ready={castReady} onActorClick={onActorClick} />
      <RelatedRow type={movie.type} related={related} onPlay={onPlay} onMovieClick={onMovieClick} />
    </div>
  )
}
