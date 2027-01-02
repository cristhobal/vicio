// What the Windows app carries inside (windows/dist/): the built page, its server in one
// file, and mpv, which plays the films. Tauri runs it before building (tauri.conf.json).
//
//   node scripts/pc-build.mjs          # all of it
//   node scripts/pc-build.mjs server   # only some: page, server, player
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const out = join(root, "windows", "dist")
const require = createRequire(import.meta.url)

// libmpv, built for Windows by shinchiro (GPL). Always this one: it is checked before it is used.
const MPV = {
  url: "https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/mpv-dev-x86_64-20261210-git-afd386480c.7z",
  sha256: "9f7cb0c52e4e1297aa5ab2e33fe59273b81646a8d93b9361042d8d4c875d3af5",
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", ...options })
  if (result.status !== 0) throw new Error(`${command} ${args[0]}: ${result.error?.message ?? result.status}`)
}

/** VICIO with the local library, as the TV's (VICIO_TV_BUILD), in its own folder. */
function page() {
  const astroPackage = require.resolve("astro/package.json")
  const { bin } = require(astroPackage)
  const astro = join(astroPackage, "..", typeof bin === "string" ? bin : bin.astro)
  run(process.execPath, [astro, "build"], { env: { ...process.env, VICIO_TV_BUILD: "1", VICIO_OUT_DIR: "./windows/dist/page" } })
}

/** One file with everything it uses: the app keeps working whatever branch the folder is on. */
async function server() {
  // esbuild comes with Vite.
  const { build } = createRequire(require.resolve("vite", { paths: [require.resolve("astro/package.json")] }))("esbuild")
  await build({
    entryPoints: [join(root, "scripts", "pc-server.mjs")],
    outfile: join(out, "server.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
    logLevel: "warning",
  })
}

async function player() {
  const dll = join(out, "libmpv-2.dll")
  const mark = join(out, "libmpv.sha256")
  if (existsSync(dll) && existsSync(mark) && readFileSync(mark, "utf8") === MPV.sha256) return
  console.log("Descargando mpv…")
  const answer = await fetch(MPV.url)
  if (!answer.ok) throw new Error(`mpv: ${answer.status}`)
  const archive = Buffer.from(await answer.arrayBuffer())
  const found = createHash("sha256").update(archive).digest("hex")
  if (found !== MPV.sha256) throw new Error(`mpv: el archivo no es el esperado (${found})`)
  const folder = mkdtempSync(join(out, "mpv-"))
  writeFileSync(join(folder, "mpv.7z"), archive)
  const programs = process.env.ProgramFiles
  const unpacker = [join(programs, "7-Zip", "7z.exe"), join(programs, "NVIDIA Corporation", "NVIDIA App", "7z.exe")].find(existsSync)
  if (unpacker) run(unpacker, ["x", "-y", "-bso0", "mpv.7z", "libmpv-2.dll"], { cwd: folder })
  // Windows' own, which opens .7z from Windows 11 on. On 10, 7-Zip is needed.
  else run(join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", "mpv.7z", "libmpv-2.dll"], { cwd: folder })
  rmSync(dll, { force: true })
  renameSync(join(folder, "libmpv-2.dll"), dll)
  writeFileSync(mark, MPV.sha256)
  rmSync(folder, { recursive: true })
}

const PARTS = { page, server, player }
const wanted = process.argv.slice(2)
mkdirSync(out, { recursive: true })
for (const part of wanted.length ? wanted : Object.keys(PARTS)) await PARTS[part]()
