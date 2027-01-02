// What the page sees of the app: window.VicioPC, with the methods native-video.ts calls on the TV box (NativePlayer.kt).
// It is there before any script of the page runs.
;(() => {
  if (window.VicioPC || window.top !== window) return
  const capabilities = __CAPABILITIES__
  // Each file opened and each jump is a turn. What the player says about an earlier one arrives late and is not true
  // any more: a jump would look finished before it starts.
  let turn = 0
  // One at a time: in the order the page asked.
  let line = Promise.resolve()
  const send = (action) => {
    const mine = turn
    line = line
      .then(() => window.__TAURI_INTERNALS__.invoke("player", { turn: mine, action }))
      .catch((error) => console.error("[player]", error))
  }
  // Two reasons for the whole screen: the film's own button, and F11, as in any window.
  let filmFull = false
  let keyFull = false
  const fit = () => send({ do: "fullscreen", on: filmFull || keyFull })
  window.addEventListener("keydown", (event) => {
    if (event.key !== "F11") return
    event.preventDefault()
    keyFull = !(filmFull || keyFull)
    filmFull = false
    fit()
  })
  window.VicioPC = {
    source: () => "pc",
    nativeCapabilities: () => capabilities,
    nativeLoad(url, at, audio, _subtitle, _subtitleTrack, play) {
      turn++
      send({ do: "load", url, at, audio, play })
    },
    // The page draws the subtitles itself.
    nativeSelectSubtitle() {},
    nativePlay: () => send({ do: "play" }),
    nativePause: () => send({ do: "pause" }),
    nativeSeek(to) {
      turn++
      send({ do: "seek", to })
    },
    nativeSetRate: (rate) => send({ do: "rate", rate }),
    nativeSetVolume: (volume) => send({ do: "volume", volume }),
    nativeSelectAudio: (index) => send({ do: "audio", index }),
    nativeSetRect: (x, y, width, height, page) => send({ do: "rect", x, y, width, height, page }),
    nativeSetFullscreen(on) {
      if (on === filmFull) return
      filmFull = on
      fit()
    },
    nativeSetBackground: (red, green, blue) => send({ do: "background", color: [red, green, blue] }),
    nativeStop() {
      turn++
      send({ do: "stop" })
    },
    deliver(about, event) {
      if (about === turn || event.type === "metrics") window.__vicioNative?.(event)
    },
  }
})()
