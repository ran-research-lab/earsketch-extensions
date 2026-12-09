import { useEffect, useRef, useState } from "react"
import {
  requestEarSketch,
  type AudioSpectrum,
  type PlaybackStatus,
} from "@earsketch/extension-sdk"

// EarSketch is always in 4/4.
const BEATS_PER_MEASURE = 4
// Beat length used when EarSketch does not report a tempo (older versions).
const FALLBACK_BEAT_MS = 500
// How often to ask for the playhead (for the readout) and for the audio (for the bars and scope).
const STATUS_POLL_MS = 500
const SPECTRUM_POLL_MS = 30

const SEGMENTS = 16
// How fast lit bars fall back down, in full heights per second.
const BAR_RELEASE = 2.2
const PEAK_HOLD_MS = 350
const PEAK_GRAVITY = 1.6

const COLORS = {
  background: "#05080a",
  frame: "#1b2a22",
  lcd: "#7dff9b",
  lcdDim: "#2b5a36",
  green: "#3dff6e",
  yellow: "#ffe14d",
  red: "#ff4d4d",
  scope: "#7dff9b",
  grid: "#0f2016",
}

interface BeatClock {
  isPlaying: boolean
  /** Beats since the start of the song (0 = first beat of measure 1). */
  beat: number
  tempo: number | null
}

/** Extrapolate the playhead from the last status EarSketch sent. */
function getBeatClock(status: PlaybackStatus | null, now: number): BeatClock {
  if (!status?.isPlaying) {
    const beat =
      status?.position !== undefined
        ? (status.position - 1) * BEATS_PER_MEASURE
        : 0
    return { isPlaying: false, beat, tempo: status?.tempo ?? null }
  }
  if (
    status.tempo &&
    status.position !== undefined &&
    status.timestamp !== undefined
  ) {
    const beatMs = 60000 / status.tempo
    const beat =
      (status.position - 1) * BEATS_PER_MEASURE +
      (now - status.timestamp) / beatMs
    return { isPlaying: true, beat, tempo: status.tempo }
  }
  const beat = (now - status.lastChangeTimestamp) / FALLBACK_BEAT_MS
  return { isPlaying: true, beat, tempo: null }
}

interface VisualizerState {
  levels: number[]
  peaks: number[]
  peakTimes: number[]
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  clock: BeatClock,
  spectrum: AudioSpectrum | null,
  state: VisualizerState,
  now: number,
  dt: number,
) {
  ctx.fillStyle = COLORS.background
  ctx.fillRect(0, 0, width, height)

  const pad = Math.max(8, Math.round(width * 0.04))
  const lcdHeight = Math.max(22, Math.round(height * 0.09))
  const scopeHeight = Math.round(height * 0.24)
  const gap = pad
  const barsTop = pad + lcdHeight + gap
  const barsHeight = height - barsTop - gap - scopeHeight - pad
  const scopeTop = barsTop + barsHeight + gap
  const innerWidth = width - pad * 2

  // --- LCD readout ---------------------------------------------------------
  ctx.strokeStyle = COLORS.frame
  ctx.lineWidth = 1
  ctx.strokeRect(pad + 0.5, pad + 0.5, innerWidth - 1, lcdHeight - 1)
  ctx.textBaseline = "middle"
  const lcdY = pad + lcdHeight / 2
  const measure = Math.floor(clock.beat / BEATS_PER_MEASURE) + 1
  const beatInMeasure = (Math.floor(clock.beat) % BEATS_PER_MEASURE) + 1
  const statusText = clock.isPlaying ? "▶ PLAY" : "■ STOP"
  const tempoText = clock.tempo ? `${Math.round(clock.tempo)} BPM` : "--- BPM"
  const positionText = `${tempoText}  ${String(measure).padStart(3, "0")}.${beatInMeasure}`
  // Shrink the text until both halves fit side by side in the display.
  const textPad = 8
  const minGap = 12
  let fontSize = lcdHeight * 0.55
  ctx.font = `bold ${fontSize}px ui-monospace, Consolas, monospace`
  const textWidth =
    ctx.measureText(statusText).width + ctx.measureText(positionText).width
  const available = innerWidth - textPad * 2 - minGap
  if (textWidth > available) {
    fontSize *= available / textWidth
    ctx.font = `bold ${fontSize}px ui-monospace, Consolas, monospace`
  }
  ctx.fillStyle = COLORS.lcd
  ctx.textAlign = "left"
  ctx.fillText(statusText, pad + textPad, lcdY)
  ctx.textAlign = "right"
  ctx.fillText(positionText, pad + innerWidth - textPad, lcdY)

  // --- Spectrum bars -------------------------------------------------------
  // One bar per frequency band of the song, low notes on the left.
  const bands = spectrum?.bands ?? []
  const barCount = Math.max(1, bands.length || state.levels.length)
  if (state.levels.length !== barCount) {
    state.levels = new Array<number>(barCount).fill(0)
    state.peaks = new Array<number>(barCount).fill(0)
    state.peakTimes = new Array<number>(barCount).fill(0)
  }
  const barSlot = innerWidth / barCount
  const barWidth = Math.max(2, barSlot * 0.72)
  const segmentSlot = barsHeight / SEGMENTS
  const segmentHeight = Math.max(1, segmentSlot * 0.7)

  for (let i = 0; i < barCount; i++) {
    const target = Math.max(0, Math.min(1, bands[i] ?? 0))

    // Instant attack, gradual release: the classic analyzer look.
    const released = state.levels[i] - BAR_RELEASE * dt
    state.levels[i] = Math.max(target, released, 0)

    if (state.levels[i] >= state.peaks[i]) {
      state.peaks[i] = state.levels[i]
      state.peakTimes[i] = now
    } else if (now - state.peakTimes[i] > PEAK_HOLD_MS) {
      state.peaks[i] = Math.max(
        state.levels[i],
        state.peaks[i] - PEAK_GRAVITY * dt,
      )
    }

    const x = pad + i * barSlot + (barSlot - barWidth) / 2
    const lit = Math.round(state.levels[i] * SEGMENTS)
    for (let s = 0; s < SEGMENTS; s++) {
      const fraction = s / SEGMENTS
      const color =
        fraction >= 0.82
          ? COLORS.red
          : fraction >= 0.58
            ? COLORS.yellow
            : COLORS.green
      const y = barsTop + barsHeight - (s + 1) * segmentSlot
      ctx.globalAlpha = s < lit ? 1 : 0.1
      ctx.fillStyle = color
      ctx.fillRect(x, y, barWidth, segmentHeight)
    }
    ctx.globalAlpha = 1

    const peakSegment = Math.min(
      SEGMENTS - 1,
      Math.round(state.peaks[i] * SEGMENTS),
    )
    if (state.peaks[i] > 0.02) {
      const y = barsTop + barsHeight - (peakSegment + 1) * segmentSlot
      ctx.fillStyle = "#ffffff"
      ctx.fillRect(x, y, barWidth, Math.max(1, segmentHeight * 0.5))
    }
  }

  // --- Oscilloscope --------------------------------------------------------
  ctx.strokeStyle = COLORS.grid
  ctx.lineWidth = 1
  ctx.strokeRect(pad + 0.5, scopeTop + 0.5, innerWidth - 1, scopeHeight - 1)
  const midY = scopeTop + scopeHeight / 2
  ctx.beginPath()
  ctx.moveTo(pad, midY)
  ctx.lineTo(pad + innerWidth, midY)
  ctx.stroke()

  // The song's actual waveform, slightly boosted so quiet passages still show.
  const waveform = spectrum?.waveform ?? []
  const amplitude = scopeHeight / 2 - 4
  ctx.save()
  ctx.strokeStyle = COLORS.scope
  ctx.lineWidth = 2
  ctx.shadowColor = COLORS.scope
  ctx.shadowBlur = 8
  ctx.beginPath()
  const steps = Math.max(1, waveform.length - 1)
  for (let k = 0; k <= steps; k++) {
    const u = k / steps
    const sample = Math.max(-1, Math.min(1, (waveform[k] ?? 0) * 1.5))
    // Taper the ends so the trace starts and ends on the center line.
    const taper = Math.sin(Math.PI * u)
    const x = pad + u * innerWidth
    const y = midY - sample * amplitude * taper
    if (k === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.stroke()
  ctx.restore()
}

export function CodeViz() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const statusRef = useRef<PlaybackStatus | null>(null)
  const spectrumRef = useRef<AudioSpectrum | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Ask EarSketch for the audio as often as possible and for the playhead now and then.
  // Requests go one at a time: EarSketch's replies carry no IDs to match them up.
  useEffect(() => {
    let cancelled = false
    let lastStatusTime = -Infinity
    const wait = (ms: number) =>
      new Promise((resolve) => window.setTimeout(resolve, ms))
    const poll = async () => {
      while (!cancelled) {
        try {
          if (performance.now() - lastStatusTime >= STATUS_POLL_MS) {
            lastStatusTime = performance.now()
            statusRef.current =
              await requestEarSketch<PlaybackStatus>("getPlaybackStatus")
          }
          spectrumRef.current =
            await requestEarSketch<AudioSpectrum>("getAudioSpectrum")
          if (!cancelled) setError(null)
          await wait(SPECTRUM_POLL_MS)
        } catch (err) {
          if (cancelled) return
          setError(
            err instanceof Error ? err.message : "EarSketch request failed",
          )
          await wait(1000)
        }
      }
    }
    void poll()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext("2d")
    if (!canvas || !ctx) return

    const resize = () => {
      const ratio = window.devicePixelRatio || 1
      const { width, height } = canvas.getBoundingClientRect()
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    const state: VisualizerState = {
      levels: [],
      peaks: [],
      peakTimes: [],
    }
    let frame = 0
    let last = performance.now()
    const tick = (time: number) => {
      const dt = Math.min(0.1, (time - last) / 1000)
      last = time
      const now = Date.now()
      const { width, height } = canvas.getBoundingClientRect()
      drawFrame(
        ctx,
        width,
        height,
        getBeatClock(statusRef.current, now),
        spectrumRef.current,
        state,
        now,
        dt,
      )
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  return (
    <main className="visualizer">
      {error && <p role="alert">{error}</p>}
      <canvas
        ref={canvasRef}
        className="visualizer-canvas"
        role="img"
        aria-label="Retro music visualizer of the song that is playing"
      />
    </main>
  )
}
