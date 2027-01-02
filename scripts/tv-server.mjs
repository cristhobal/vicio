// Serves VICIO with the LOCAL library to the Android TV app, in production form:
// one optimized bundle (~0.7 MB) instead of the dev server's 80+ unbundled
// modules (~5 MB of debug React), which the TV box took seconds to parse.
//
//   node scripts/tv-server.mjs --build   # build dist-tv/ first, then serve
//   node scripts/tv-server.mjs           # serve the existing dist-tv/
//
// Browsers get the same page: at home, or anywhere through Tailscale (`tailscale serve`),
// where VICIO WEB opens it while the disk is connected (src/lib/pc-link.ts).
//
// This only runs on this PC. The build goes to dist-tv/ (VICIO_TV_BUILD=1, see
// astro.config.mjs); the Vercel deployment builds dist/ without it and never
// contains the local-library code or this server.
//
// The local-media API is the same middleware `pnpm dev` uses
// (scripts/local-media-server.mjs). Port 4321 like the dev server, so the TV
// app finds it the same way.
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { createServer } from "node:http"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { loadEnv, pageServer } from "./page-server.mjs"

const root = fileURLToPath(new URL("..", import.meta.url))
const distDir = join(root, "dist-tv")
const port = Number(process.env.PORT) || 4321

loadEnv(root)

if (process.argv.includes("--build")) {
  console.log("Compilando VICIO para el TV (dist-tv)…")
  const require = createRequire(import.meta.url)
  const astroPackage = require.resolve("astro/package.json")
  const { bin } = require(astroPackage)
  const astroBin = join(astroPackage, "..", typeof bin === "string" ? bin : bin.astro)
  const result = spawnSync(process.execPath, [astroBin, "build"], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, VICIO_TV_BUILD: "1" },
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
if (!existsSync(join(distDir, "index.html"))) {
  console.error("Falta dist-tv/. Ejecuta: node scripts/tv-server.mjs --build")
  process.exit(1)
}

const { localMediaDevPlugin } = await import("./local-media-server.mjs")
const { handleCastUpgrade } = await import("./cast-hub.mjs")
const { handleArtwork } = await import("./artwork-pack.mjs")
const { handleTitles } = await import("./title-details.mjs")
const { handleLibraryStatus } = await import("./library-status.mjs")
const { sharedCatalog } = await import("./shared-catalog.mjs")
const middlewares = [handleArtwork, handleTitles, handleLibraryStatus, sharedCatalog()]
localMediaDevPlugin().configureServer({ middlewares: { use: (fn) => middlewares.push(fn) } })

const server = createServer(pageServer(distDir, middlewares))

// VICIO Cast: the phone ↔ TV session channel (scripts/cast-hub.mjs).
server.on("upgrade", (req, socket) => {
  if (!handleCastUpgrade(req, socket)) socket.destroy()
})

server.listen(port, "0.0.0.0", () => {
  console.log(`\nVICIO para el TV listo en el puerto ${port}:`)
  for (const addresses of Object.values(networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal && /^(192\.168|10)\./.test(address.address)) {
        console.log(`  http://${address.address}:${port}/`)
      }
    }
  }
  console.log("Deja esta ventana abierta mientras veas películas en el TV.")
})
