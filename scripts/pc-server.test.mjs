// The Windows app's server: what it says to the app, who it answers to, and who keeps what.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, request } from "node:http"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import { after, before, test } from "node:test"

const PORT = 4397
const OTHER_PORT = 4396
const script = resolve(import.meta.dirname, "pc-server.mjs")
const home = mkdtempSync(join(tmpdir(), "vicio-pc-"))
const library = join(home, "Peliculas")
const said = []
let waiting = null
let app
let other
const askedToOther = []

const ask = (path, { headers = {}, method = "GET", body } = {}) =>
  new Promise((done, fail) => {
    const asked = request({ host: "127.0.0.1", port: PORT, path, method, headers }, (answer) => {
      let text = ""
      answer.on("data", (part) => (text += part))
      answer.on("end", () => done({ status: answer.statusCode, text }))
    })
    asked.on("error", fail)
    asked.end(body)
  })

const nextLine = () =>
  new Promise((done) => {
    if (said.length) done(said.shift())
    else waiting = done
  })

before(async () => {
  mkdirSync(library)
  mkdirSync(join(home, "page"))
  writeFileSync(join(library, "Una película (2020).mkv"), "x")
  writeFileSync(join(home, "page", "index.html"), "<title>Vicio</title>")
  other = createServer((req, res) => {
    askedToOther.push(`${req.method} ${req.url}`)
    res.setHeader("content-type", "application/json")
    res.end(JSON.stringify(req.url.startsWith("/api/local-prefs") ? { prefs: {} } : { kept: "there" }))
  }).listen(OTHER_PORT, "127.0.0.1")
  app = spawn(process.execPath, [script], {
    cwd: home,
    env: {
      ...process.env,
      VICIO_PC_PORT: String(PORT),
      VICIO_OTHER_PORT: String(OTHER_PORT),
      VICIO_PC_PAGE: join(home, "page"),
      LOCAL_MOVIES_DIR: library,
      LOCAL_MOVIES_DIR_WINDOWS: library,
      LOCAL_MOVIES_DIR_LINUX: library,
      LOCAL_MOVIES_DIR_MAC: library,
    },
  })
  createInterface({ input: app.stdout }).on("line", (line) => {
    if (!line.startsWith("vicio: ")) return
    if (waiting) waiting(line.slice(7))
    else said.push(line.slice(7))
    waiting = null
  })
  assert.equal(await nextLine(), "ready")
})

after(() => {
  app.kill()
  other.close()
  // The ffmpeg it had at work takes a moment to go, and the folder is where it runs.
  rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
})

test("it says where a film is on the disk, and nothing outside the library", async () => {
  app.stdin.write(`open http://127.0.0.1:${PORT}/api/local-video/Una%20pel%C3%ADcula%20(2020).mkv\n`)
  assert.equal(await nextLine(), `file ${join(library, "Una película (2020).mkv")}`)
  app.stdin.write("open /api/local-video/..%2F..%2Fsecret.txt\n")
  assert.equal(await nextLine(), "none")
  app.stdin.write("open /api/local-video/%E0%A4%A\n")
  assert.equal(await nextLine(), "none")
})

test("only its own page is answered", async () => {
  assert.equal((await ask("/")).status, 200)
  assert.equal((await ask("/watch/movie/1-a")).text, "<title>Vicio</title>")
  assert.equal((await ask("/api/local-library", { headers: { origin: "https://elsewhere.com" } })).status, 403)
  assert.equal((await ask("/api/local-library", { headers: { host: "elsewhere.com" } })).status, 403)
})

test("the page does what an assistant on this PC asks, if it has the token", async () => {
  const origin = `http://127.0.0.1:${PORT}`
  const line = (headers) => new WebSocket(`ws://127.0.0.1:${PORT}/api/cast`, { headers })
  for (const headers of [{ origin: "https://elsewhere.com" }, {}]) {
    assert.equal(await new Promise((done) => {
      const refused = line(headers)
      refused.onopen = () => done("in")
      refused.onerror = () => done("out")
    }), "out")
  }
  const token = readFileSync(join(home, ".vicio-data", "remote-token.txt"), "utf8").trim()
  const headers = { "x-vicio-remote": token, "content-type": "application/json" }
  const status = async () => JSON.parse((await ask("/api/remote/status", { headers })).text).tvs
  assert.equal((await ask("/api/remote/status")).status, 403)
  assert.equal((await ask("/api/remote/status", { headers: { ...headers, origin: "https://elsewhere.com" } })).status, 403)
  assert.deepEqual(await status(), [])

  const page = line({ origin })
  await new Promise((done, fail) => Object.assign(page, { onopen: done, onerror: fail }))
  const send = (message) => page.send(JSON.stringify(message))
  page.onmessage = ({ data }) => {
    const { type, id, action, value } = JSON.parse(data)
    if (type === "remote") send({ type: "remote-result", id, ok: true, message: `${action} ${value}`, now: { player: true, position: value } })
  }
  send({ type: "hello", role: "tv", deviceId: "tv-aaaaaaaa", name: "VICIO PC" })
  send({ type: "now", player: false })
  while (!(await status())[0]?.now) await new Promise((done) => setTimeout(done, 20))
  const body = JSON.stringify({ action: "seek", value: 90 })
  const answer = JSON.parse((await ask("/api/remote/command", { method: "POST", headers, body })).text)
  assert.deepEqual([answer.ok, answer.message, answer.now.position], [true, "seek 90", 90])
  page.close()
})

test("the catalog is kept here even if the other server knows nothing of it", async () => {
  const title = { id: "1", title: "Una película" }
  const catalog = { version: 1, lang: "es", library: "{}", savedAt: 1, movies: [title], series: [], anime: [] }
  const path = "/api/local-catalog?lang=es"
  assert.equal((await ask(path, { method: "PUT", body: JSON.stringify(catalog) })).status, 204)
  const kept = readFileSync(join(home, ".vicio-data", "catalog-es.json"), "utf8")
  assert.deepEqual(JSON.parse(kept).movies, [title])
  assert.ok(!askedToOther.some((asked) => asked.includes("local-catalog")))
})

test("what is kept goes to the other server while it is there, and is kept here when it isn't", async () => {
  const entry = JSON.stringify({ progress: { a: { currentTime: 5, duration: 10, updatedAt: Date.now() } } })
  const save = () => ask("/api/local-progress", { method: "PUT", headers: { "content-type": "application/json" }, body: entry })
  assert.deepEqual(JSON.parse((await save()).text), { kept: "there" })
  assert.ok(askedToOther.includes("PUT /api/local-progress"))
  await new Promise((done) => {
    other.close(done)
    other.closeAllConnections()
  })
  // The first one after it goes still counts on it, and is not lost.
  assert.deepEqual(JSON.parse((await save()).text), { ok: true })
  assert.equal(JSON.parse((await ask("/api/local-progress")).text).progress.a.currentTime, 5)
})

test("it ends with the app", async () => {
  const closed = new Promise((done) => app.once("close", done))
  app.stdin.end()
  await closed
})
