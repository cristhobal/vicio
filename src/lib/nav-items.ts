// The app's sections, as every menu lists them: the TV's rail, the panel that slides in on
// a phone and the bar on top of the website.
import { Clapperboard, Film, Home, Library, Tv, type LucideIcon } from "lucide-react"

export interface NavItem {
  id: string
  label: string
  icon: LucideIcon
}

export function navItems(t: (key: string) => string, { hasSeries, hasAnime }: { hasSeries: boolean; hasAnime: boolean }): NavItem[] {
  return [
    { id: "home", label: t("nav.home"), icon: Home },
    { id: "movies", label: t("nav.movies"), icon: Film },
    ...(hasSeries ? [{ id: "series", label: t("nav.series"), icon: Tv }] : []),
    ...(hasAnime ? [{ id: "anime", label: t("nav.anime"), icon: Clapperboard }] : []),
    { id: "library", label: t("nav.library"), icon: Library },
  ]
}
