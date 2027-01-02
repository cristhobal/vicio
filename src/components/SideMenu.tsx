"use client"

// The menu on a phone or a tablet: a panel from the left with the sections.
import { useState } from "react"
import { ChevronRight, Menu, X } from "lucide-react"

import { VicioWordmark } from "@/components/VicioLogo"
import { Button } from "@/components/ui/button"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { useI18n } from "@/i18n/I18nProvider"
import { navItems } from "@/lib/nav-items"

interface SideMenuProps {
  currentPage: string
  hasSeries: boolean
  hasAnime: boolean
  onNavigate?: (page: string) => void
}

// A Sheet (Radix Dialog), not a Vaul Drawer: Vaul rubber-bands a drag away from the dismiss
// direction, which on a side panel pinned to the edge just tears it off that edge and
// exposes the page behind it.
export default function SideMenu({ currentPage, hasSeries, hasAnime, onNavigate }: SideMenuProps) {
  const [open, setOpen] = useState(false)
  const { t } = useI18n()
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="text-neutral-400 lg:hidden" aria-label={t("nav.main")}>
          <Menu className="size-5" />
        </Button>
      </SheetTrigger>
      <SheetContent
        side="left"
        showCloseButton={false}
        overlayClassName="bg-[rgba(0,0,0,0.6)] supports-backdrop-filter:backdrop-blur-none"
        // The width carries the `data-[side=left]` prefix so it overrides the
        // variant-scoped `w-3/4` in the base styles instead of tying on specificity.
        className="gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground shadow-2xl data-[side=left]:w-[min(86vw,20rem)] data-[side=left]:sm:max-w-none"
      >
        <SheetHeader className="h-16 shrink-0 flex-row items-center justify-between gap-0 border-b border-sidebar-border/60 py-0 pr-4 pl-6">
          <SheetTitle className="text-sidebar-foreground">
            <VicioWordmark className="h-5 w-auto" />
          </SheetTitle>
          <SheetClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="rounded-full text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
              aria-label={t("nav.close")}
            >
              <X className="size-5" />
            </Button>
          </SheetClose>
          <SheetDescription className="sr-only">{t("nav.main")}</SheetDescription>
        </SheetHeader>
        <nav aria-label={t("nav.main")} className="min-h-0 flex-1 overflow-y-auto px-3 py-4">
          <ul className="flex flex-col gap-1">
            {navItems(t, { hasSeries, hasAnime }).map(({ id, label, icon: Icon }) => {
              const active = currentPage === id
              return (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => {
                      onNavigate?.(id)
                      setOpen(false)
                    }}
                    className={`group relative flex w-full cursor-pointer items-center gap-3.5 overflow-hidden rounded-xl py-2.5 pr-3 pl-3.5 text-base outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-sidebar-ring ${
                      active
                        ? "bg-gradient-to-r from-sidebar-accent to-sidebar-accent/25 text-sidebar-accent-foreground"
                        : "text-sidebar-foreground/60 hover:bg-sidebar-accent/40 hover:text-sidebar-foreground active:scale-[0.985]"
                    }`}
                  >
                    {/* Active rail — reads at a glance without relying on the fill alone */}
                    {active && (
                      <span
                        aria-hidden
                        className="absolute top-1/2 left-0 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-sidebar-primary"
                      />
                    )}
                    <span
                      className={`flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors ${
                        active
                          ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                          : "bg-sidebar-accent/40 text-sidebar-foreground/55 group-hover:bg-sidebar-accent/70 group-hover:text-sidebar-foreground"
                      }`}
                    >
                      <Icon className="size-[1.1rem]" />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-left font-medium">{label}</span>
                    <ChevronRight
                      aria-hidden
                      className={`size-4 shrink-0 transition-opacity ${active ? "opacity-45" : "opacity-0 group-hover:opacity-30"}`}
                    />
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
      </SheetContent>
    </Sheet>
  )
}
