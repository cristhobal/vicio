// The Windows app's server (windows/): the built page and the local library, only for this PC.
//
// The app starts it and ends with it: they talk over its input and output, one line each.
//   open <address>  → file <path> | none   the film to play. mpv reads it from the disk itself.
//   close                                  nobody is watching it any more
// And on its own, once: ready, or taken if something else has the port.
//
// It runs in VICIO's folder (the app says which), where .env, .vicio-data and .media-cache
// are: the same library, resume points and choices as in the browser and on the TV.
import { EventEmitter } from "node:events"
import { createServer, request } from "node:http"
import { dirname, join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { Readable } from "node:stream"
import { fileURLToPath } from "node:url"
import { loadEnv, pageServer } from "./page-server.mjs"

const port = Number(process.env.VICIO_PC_PORT) || 4331
const distDir = resolve(process.env.VICIO_PC_PAGE || join(dirname(fileURLToPath(import.meta.url)), "page"))
/** The TV's server, or `pnpm dev`. */
const OTHER_PORT = Number(process.env.VICIO_OTHER_PORT) || 4321
const VIDEO_API_PREFIX = "/api/local-video/"

const say = (line) => process.stdout.write(`vicio: ${line}\n`)

loadEnv(process.cwd())

const { libraryDir, localMediaDevPlugin, resolveLibraryPath } = await import("./local-media-server.mjs")
const { handleArtwork } = await import("./artwork-pack.mjs")
const { handleTitles } = await import("./title-details.mjs")
const { handleLibraryStatus } = await import("./library-status.mjs")
const { sharedCatalog } = await import("./shared-catalog.mjs")
const { handleCastUpgrade } = await import("./cast-hub.mjs")
const { watch } = await import("./watched-files.mjs")

const own = `127.0.0.1:${port}`

// Only the app's page: any other one open in a browser could ask this address too.
function onlyOurs(req, res, next) {
  if (req.headers.host === own && (!req.headers.origin || req.headers.origin === `http://${own}`)) return next()
  res.statusCode = 403
  res.end()
}

// The page stays on the line for what an assistant on this PC asks (remote-api.mjs, with its
// token): play this, pause, go to that minute. As on the TV, but each app with its own server.
function onUpgrade(req, socket) {
  const isOurs = req.headers.host === own && req.headers.origin === `http://${own}`
  if (!isOurs || !handleCastUpgrade(req, socket)) socket.destroy()
}

// What is kept (resume points, choices) is read, changed and written back whole. With the
// TV's server running too there would be two doing it on the same files, and one could undo
// what the other has just saved: then that one does it for both.
const KEPT = ["/api/local-progress", "/api/local-prefs", "/api/local-featured"]
const LOOK_EVERY_MS = 10 * 1000
const MAX_BYTES = 32 * 1024 * 1024
let isOtherUp = false

/** One request to the other server: its status, headers and body. */
function askOther(path, { method = "GET", headers = {}, body = null, timeout = 15000 } = {}) {
  return new Promise((done, fail) => {
    const asked = request({ host: "127.0.0.1", port: OTHER_PORT, path, method, headers, timeout }, (answer) => {
      const parts = []
      answer.on("data", (part) => parts.push(part))
      answer.on("end", () => done({ status: answer.statusCode, headers: answer.headers, body: Buffer.concat(parts) }))
      answer.on("error", fail)
    })
    asked.on("timeout", () => asked.destroy(new Error("timeout")))
    asked.on("error", fail)
    asked.end(body)
  })
}

async function lookForOther() {
  try {
    const answer = await askOther("/api/local-prefs", { timeout: 1000 })
    isOtherUp = answer.status === 200 && Boolean(JSON.parse(answer.body.toString("utf8")).prefs)
  } catch {
    isOtherUp = false
  }
}

async function keptByOther(req, res, next) {
  const path = req.url.split("?")[0]
  if (!isOtherUp || !KEPT.includes(path)) return next()
  const parts = []
  let size = 0
  for await (const part of req) {
    size += part.length
    if (size > MAX_BYTES) {
      res.statusCode = 413
      return res.end()
    }
    parts.push(part)
  }
  const body = Buffer.concat(parts)
  const { host: _host, origin: _origin, connection: _connection, ...headers } = req.headers
  try {
    const answer = await askOther(req.url, { method: req.method, headers, body })
    const { connection: _closing, "transfer-encoding": _pieces, ...kept } = answer.headers
    res.writeHead(answer.status, { ...kept, "content-length": answer.body.length })
    res.end(answer.body)
  } catch {
    // It has just gone: done here, with what had been read of the request.
    isOtherUp = false
    const again = Object.assign(Readable.from(size ? [body] : []), { method: req.method, url: req.url, headers: req.headers, socket: req.socket })
    return pageServer(distDir, middlewares.slice(middlewares.indexOf(keptByOther) + 1))(again, res)
  }
}

const middlewares = [onlyOurs, keptByOther, handleArtwork, handleTitles, handleLibraryStatus, sharedCatalog()]
// Without the search for languages over the whole library: it would read the drive the film comes from.
localMediaDevPlugin({ scan: false }).configureServer({ middlewares: { use: (fn) => middlewares.push(fn) } })

/** Whoever watches the film, for watched-files.mjs: what is done ahead for it goes on while it lasts. */
let viewer = null
function leave() {
  viewer?.emit("close")
  viewer = null
}

function open(address) {
  const { pathname } = new URL(address, "http://vicio")
  const dir = libraryDir()
  const file = pathname.startsWith(VIDEO_API_PREFIX) && dir ? resolveLibraryPath(dir, pathname.slice(VIDEO_API_PREFIX.length)) : null
  leave()
  if (!file) return say("none")
  viewer = new EventEmitter()
  watch(file, viewer)
  say(`file ${file}`)
}

const orders = createInterface({ input: process.stdin })
orders.on("line", (line) => {
  try {
    if (line.startsWith("open ")) open(line.slice(5))
    else if (line === "close") leave()
  } catch (error) {
    console.error(error)
    say("none")
  }
})
// The app has closed, however it was.
orders.on("close", () => process.exit())

await lookForOther()
setInterval(lookForOther, LOOK_EVERY_MS).unref()
createServer(pageServer(distDir, middlewares))
  .on("upgrade", onUpgrade)
  .on("error", (error) => say(error.code === "EADDRINUSE" ? "taken" : `failed ${error.message}`))
  .listen(port, "127.0.0.1", () => say("ready"))
