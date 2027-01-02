"use client"

import { useState, useEffect, useRef } from "react"
import { Search, X } from "lucide-react"
import { useI18n } from "@/i18n/I18nProvider"
import SideMenu from "@/components/SideMenu"
import { navItems } from "@/lib/nav-items"
import { useScrollViewport } from "@/lib/scroll-container"
import { VicioWordmark } from "@/components/VicioLogo"

interface HeaderProps {
  searchQuery: string
  onSearchChange: (query: string) => void
  onNavigate?: (page: string) => void
  currentPage?: string
  hasSeries?: boolean
  hasAnime?: boolean
}

/** The bar on top. On a PC it has the sections; narrower, they are in the side menu. */
export default function Header({
  searchQuery,
  onSearchChange,
  onNavigate,
  currentPage = "home",
  hasSeries = true,
  hasAnime = true,
}: HeaderProps) {
  const [isScrolled, setIsScrolled] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const { t } = useI18n()
  const searchInputRef = useRef<HTMLInputElement>(null)
  const mobileSearchInputRef = useRef<HTMLInputElement>(null)
  const scrollViewport = useScrollViewport()

  useEffect(() => {
    if (!scrollViewport) return
    const onScroll = () => setIsScrolled(scrollViewport.scrollTop > 50)
    onScroll()
    scrollViewport.addEventListener("scroll", onScroll, { passive: true })
    return () => scrollViewport.removeEventListener("scroll", onScroll)
  }, [scrollViewport])

  useEffect(() => {
    if (!searchOpen) return
    const isMobile = window.matchMedia("(max-width: 639px)").matches
    if (isMobile) {
      mobileSearchInputRef.current?.focus()
    } else {
      searchInputRef.current?.focus()
    }
  }, [searchOpen])

  return (
    <header className="fixed top-0 right-0 left-0 z-40 border-b border-transparent">
      {/* The frosted glass once the page is scrolled: one pane that comes and goes. Its blur
          growing from nothing was a different blur every frame, and the graphics card had to
          get each one ready: the page stopped for a third of a second as one began to scroll. */}
      <div
        aria-hidden
        className={`header-glass pointer-events-none absolute inset-x-0 top-0 -bottom-px -z-10 border-b border-white/5 bg-black/70 backdrop-blur-xl transition-opacity duration-500 ${
          isScrolled ? "opacity-100" : "opacity-0"
        }`}
      />
      <div className="content-container flex h-14 items-center gap-2 sm:h-16 sm:gap-4">
        {/* Logo */}
        <button
          onClick={() => onNavigate?.("home")}
          className="flex min-w-0 shrink-0 cursor-pointer items-center"
        >
          <VicioWordmark className="h-5 w-auto text-white sm:h-6" />
        </button>
        <span className="mx-3 hidden h-5 w-px shrink-0 bg-white/20 lg:block" />
        <nav aria-label={t("nav.main")} className="hidden items-center gap-0.5 lg:flex xl:gap-1">
          {navItems(t, { hasSeries, hasAnime }).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={currentPage === id ? "page" : undefined}
              onClick={() => onNavigate?.(id)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors xl:px-3 ${
                currentPage === id ? "text-white" : "text-neutral-400 hover:text-white"
              }`}
            >
              <Icon className="size-4 shrink-0" />
              {label}
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:gap-2">
          {/* Mobile animated search */}
          <div className="relative flex min-w-0 items-center sm:hidden">
            <div
              className={`flex cursor-pointer items-center overflow-hidden rounded-lg transition-all duration-300 ease-in-out ${
                searchOpen
                  ? "w-[min(11rem,calc(100vw-8rem))] bg-neutral-900"
                  : "w-9"
              }`}
              onClick={() => {
                if (!searchOpen) setSearchOpen(true)
              }}
            >
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-white/10">
                <Search className="size-4 text-neutral-500" />
              </div>
              <input
                ref={mobileSearchInputRef}
                type="text"
                placeholder={t("common.searchShort")}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                className={`h-9 min-w-0 bg-transparent text-sm text-white placeholder:text-neutral-500 outline-none transition-all duration-300 ${
                  searchOpen ? "w-full pr-2 opacity-100" : "w-0 p-0 opacity-0"
                }`}
              />
              {searchOpen && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    if (searchQuery) {
                      onSearchChange("")
                    } else {
                      setSearchOpen(false)
                    }
                  }}
                  className="mr-2 shrink-0 cursor-pointer text-neutral-500 hover:text-white"
                  aria-label="Cerrar busqueda"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Desktop animated search */}
          <div className="relative hidden items-center sm:flex">
            <div
              className={`flex items-center overflow-hidden transition-all duration-300 ease-in-out cursor-pointer rounded-lg ${
                searchOpen
                  ? "w-48 bg-neutral-900 md:w-60"
                  : "w-9"
              }`}
              onClick={() => {
                if (!searchOpen) {
                  setSearchOpen(true)
                } else if (!searchQuery) {
                  setSearchOpen(false)
                }
              }}
            >
              <div className="flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-white/10">
                <Search className="size-4 text-neutral-500" />
              </div>
              <input
                ref={searchInputRef}
                type="text"
                placeholder={t("common.searchContent")}
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                className={`h-9 bg-transparent text-sm text-white placeholder:text-neutral-500 outline-none transition-all duration-300 ${
                  searchOpen ? "w-full pr-2 opacity-100" : "w-0 p-0 opacity-0"
                }`}
                onFocus={() => { if (!searchOpen) setSearchOpen(true) }}
              />
              {searchQuery && searchOpen && (
                <button
                  onClick={(e) => {
                    e.stopPropagation()
                    onSearchChange("")
                  }}
                  className="mr-2 shrink-0 cursor-pointer text-neutral-500 hover:text-white"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>

          <SideMenu currentPage={currentPage} hasSeries={hasSeries} hasAnime={hasAnime} onNavigate={onNavigate} />
        </div>
      </div>
    </header>
  )
}
