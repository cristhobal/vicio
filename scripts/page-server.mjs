// A built page and its local-library API, served from this PC: what the TV's server
// (tv-server.mjs) and the Windows app's (pc-server.mjs) have in common.
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs"
import { extname, join, normalize, sep } from "node:path"
import { gzipSync } from "node:zlib"

/** .env → process.env (LOCAL_MOVIES_DIR…), as Vite does for `pnpm dev`. */
export function loadEnv(root) {
  const envFile = join(root, ".env")
  if (!existsSync(envFile)) return
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (match && process.env[match[1]] === undefined) {
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2")
    }
  }
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
}

// The page's code compressed, a third of its size: away from home it goes up this PC's connection.
const SQUEEZABLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".svg", ".txt", ".xml", ".wasm"])
/** file → { at: its mtime, body } */
const squeezed = new Map()

function squeeze(file, at) {
  const known = squeezed.get(file)
  if (known?.at === at) return known.body
  const body = gzipSync(readFileSync(file))
  squeezed.set(file, { at, body })
  return body
}

/** Static files from `distDir`; every other path is a client route → index.html. */
function serveStatic(distDir, req, res) {
  const path = decodeURIComponent(new URL(req.url, "http://tv").pathname)
  let file = normalize(join(distDir, path))
  if (!file.startsWith(distDir + sep) && file !== distDir) {
    res.statusCode = 403
    return res.end()
  }
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (extname(path)) {
      res.statusCode = 404
      return res.end()
    }
    file = join(distDir, "index.html")
  }
  const hashed = path.startsWith("/_astro/")
  res.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream")
  // Bundles are content-hashed: cache them for good; the page itself never.
  res.setHeader("Cache-Control", hashed ? "public, max-age=31536000, immutable" : "no-cache")
  const { size, mtimeMs } = statSync(file)
  if (SQUEEZABLE.has(extname(file))) {
    res.setHeader("Vary", "Accept-Encoding")
    if (size > 1024 && /\bgzip\b/.test(req.headers["accept-encoding"] ?? "")) {
      const body = squeeze(file, mtimeMs)
      res.setHeader("Content-Encoding", "gzip")
      res.setHeader("Content-Length", body.length)
      return res.end(req.method === "HEAD" ? undefined : body)
    }
  }
  res.setHeader("Content-Length", size)
  if (req.method === "HEAD") return res.end()
  createReadStream(file).pipe(res)
}

/** What answers each request: the API's middlewares, in order, and the page in `distDir`. */
export function pageServer(distDir, middlewares) {
  return (req, res) => {
    let index = 0
    const next = (error) => {
      if (error) {
        console.error(error)
        if (!res.headersSent) res.statusCode = 500
        return res.end()
      }
      const handler = middlewares[index++]
      if (handler) {
        Promise.resolve(handler(req, res, next)).catch(next)
      } else {
        serveStatic(distDir, req, res)
      }
    }
    next()
  }
}
