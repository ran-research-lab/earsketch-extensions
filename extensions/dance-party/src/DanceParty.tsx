import { useEffect, useRef, useState } from "react"
import {
  provideApiFunctions,
  requestEarSketch,
  type PlaybackStatus,
} from "@earsketch/extension-sdk"
import "./DanceParty.css"

const MOVES = ["WAVE", "CLAP", "JUMP", "SWAY", "DISCO", "SPIN"] as const
type Move = (typeof MOVES)[number]

/** One fitDance() call from the student's script. */
interface Dance {
  move: Move
  start: number
  end: number
}

// EarSketch is always in 4/4.
const BEATS_PER_MEASURE = 4
const STATUS_POLL_MS = 250

// ---------------------------------------------------------------------------
// fitDance(move, start, end)
// ---------------------------------------------------------------------------

function parseDance(args: unknown[]): Dance {
  if (args.length !== 3) {
    throw new Error(
      `fitDance() takes 3 arguments (move, start, end) but got ${args.length}.`,
    )
  }
  const [move, start, end] = args
  const name = typeof move === "string" ? move.toUpperCase() : ""
  if (!MOVES.includes(name as Move)) {
    throw new Error(
      `fitDance(): move must be one of ${MOVES.map((m) => `"${m}"`).join(", ")}.`,
    )
  }
  if (typeof start !== "number" || typeof end !== "number") {
    throw new Error("fitDance(): start and end must be numbers (measures).")
  }
  if (start < 1) {
    throw new Error("fitDance(): start must be measure 1 or later.")
  }
  if (end <= start) {
    throw new Error("fitDance(): end must be after start.")
  }
  return { move: name as Move, start, end }
}

/** The move at a measure: like fitMedia(), a later call wins where calls overlap. */
function getDanceAt(dances: Dance[], measure: number) {
  for (let i = dances.length - 1; i >= 0; i--) {
    if (measure >= dances[i].start && measure < dances[i].end) return dances[i]
  }
  return null
}

// ---------------------------------------------------------------------------
// Beat clock
// ---------------------------------------------------------------------------

interface Clock {
  isPlaying: boolean
  /** Playhead in measures, 1-based. */
  measure: number
  /** Beats since the start of the song. */
  beat: number
}

function getClock(status: PlaybackStatus | null, now: number): Clock {
  let measure = status?.position ?? 1
  if (status?.isPlaying && status.tempo && status.timestamp !== undefined) {
    const measureMs = (60000 / status.tempo) * BEATS_PER_MEASURE
    measure += (now - status.timestamp) / measureMs
  }
  return {
    isPlaying: !!status?.isPlaying,
    measure,
    beat: (measure - 1) * BEATS_PER_MEASURE,
  }
}

// ---------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------

/** Joint angles in radians. Limbs: 0 points straight down, positive swings away from the body. */
interface Pose {
  rise: number // how far the body is lifted, in body units
  lean: number // torso tilt, positive to the right
  scaleX: number // squash horizontally to fake a spin
  leftArm: [number, number] // shoulder, elbow (relative to upper arm)
  rightArm: [number, number]
  leftLeg: [number, number] // hip, knee
  rightLeg: [number, number]
}

const ease = (t: number) =>
  0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, t)))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function getPose(move: Move | null, beat: number, time: number): Pose {
  const phase = beat - Math.floor(beat)
  const beatIndex = Math.floor(beat)
  // A short dip of the knees on every beat.
  const pulse = Math.exp(-phase * 6)
  const base: Pose = {
    rise: -0.12 * pulse,
    lean: 0,
    scaleX: 1,
    leftArm: [0.2, 0.15],
    rightArm: [0.2, 0.15],
    leftLeg: [0.1 + 0.1 * pulse, -0.2 * pulse],
    rightLeg: [0.1 + 0.1 * pulse, -0.2 * pulse],
  }

  switch (move) {
    case null: {
      // Waiting: standing and breathing.
      const breathe = Math.sin(time / 600) * 0.03
      return { ...base, rise: breathe, leftLeg: [0.1, 0], rightLeg: [0.1, 0] }
    }
    case "WAVE":
      return {
        ...base,
        lean: -0.05,
        rightArm: [2.5, Math.sin(phase * 2 * Math.PI) * 0.7],
      }
    case "CLAP": {
      // Hands meet in front of the chest on the beat.
      const open = ease(phase * 2)
      return {
        ...base,
        leftArm: [lerp(0.9, 1.3, open), lerp(-2.1, -0.5, open)],
        rightArm: [lerp(0.9, 1.3, open), lerp(-2.1, -0.5, open)],
      }
    }
    case "JUMP": {
      // Take off after the beat, land on the next one.
      const air = Math.sin(Math.PI * phase)
      return {
        ...base,
        rise: 0.9 * air - 0.15 * pulse,
        leftArm: [0.4 + 2.2 * air, 0.2],
        rightArm: [0.4 + 2.2 * air, 0.2],
        leftLeg: [0.15 + 0.2 * air, -0.5 * air],
        rightLeg: [0.15 + 0.2 * air, -0.5 * air],
      }
    }
    case "SWAY": {
      // One side per beat.
      const side = Math.sin(Math.PI * beat)
      return {
        ...base,
        lean: 0.22 * side,
        leftArm: [1.3 - 0.3 * side, 0.3],
        rightArm: [1.3 + 0.3 * side, 0.3],
      }
    }
    case "DISCO": {
      // Point up and to the right on one beat, down across the body on the next.
      const up = beatIndex % 2 === 0
      const toUp = ease(phase * 4)
      const from = up ? -0.4 : 2.6
      const to = up ? 2.6 : -0.4
      return {
        ...base,
        lean: up ? 0.08 : -0.04,
        rightArm: [lerp(from, to, toUp), 0],
        leftArm: [0.7, -2.0], // hand on hip
      }
    }
    case "SPIN": {
      // One full turn per measure.
      const turn = (beat / BEATS_PER_MEASURE) * 2 * Math.PI
      return {
        ...base,
        scaleX: Math.cos(turn),
        leftArm: [1.5, 0.1],
        rightArm: [1.5, 0.1],
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

const MOVE_COLORS: Record<Move, string> = {
  WAVE: "#5ee6ff",
  CLAP: "#ffd166",
  JUMP: "#7dff9b",
  SWAY: "#c792ff",
  DISCO: "#ff6bcb",
  SPIN: "#ff9f5e",
}

function drawFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  clock: Clock,
  dances: Dance[],
  time: number,
) {
  const dance = clock.isPlaying ? getDanceAt(dances, clock.measure) : null
  const move = dance?.move ?? null
  const color = move ? MOVE_COLORS[move] : "#e8e6f0"

  // Stage and spotlight.
  ctx.fillStyle = "#120b24"
  ctx.fillRect(0, 0, width, height)
  const floorY = height * 0.86
  const spot = ctx.createRadialGradient(
    width / 2,
    floorY,
    0,
    width / 2,
    floorY,
    Math.max(width, height) * 0.7,
  )
  spot.addColorStop(0, move ? `${color}55` : "#ffffff18")
  spot.addColorStop(1, "#120b2400")
  ctx.fillStyle = spot
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = "#ffffff14"
  ctx.fillRect(0, floorY, width, height - floorY)

  // Move name.
  ctx.textAlign = "center"
  ctx.textBaseline = "top"
  ctx.fillStyle = color
  ctx.font = `bold ${Math.round(Math.min(width / 8, height / 12))}px system-ui, sans-serif`
  ctx.fillText(
    move ?? (clock.isPlaying ? "…" : "READY"),
    width / 2,
    height * 0.04,
  )

  // Dancer.
  const pose = getPose(move, clock.beat, time)
  const unit = Math.min(height * 0.11, width * 0.14)
  const hipX = width / 2
  const hipY = floorY - unit * 2.6 - pose.rise * unit
  ctx.save()
  ctx.translate(hipX, hipY)
  ctx.scale(
    Math.abs(pose.scaleX) < 0.15
      ? 0.15 * Math.sign(pose.scaleX || 1)
      : pose.scaleX,
    1,
  )
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = unit * 0.28
  ctx.lineCap = "round"
  ctx.lineJoin = "round"
  ctx.shadowColor = color
  ctx.shadowBlur = move ? unit * 0.6 : 0

  const limb = (
    fromX: number,
    fromY: number,
    side: number,
    [first, second]: [number, number],
    length1: number,
    length2: number,
    baseAngle = 0,
  ) => {
    const a1 = baseAngle + side * first
    const midX = fromX + Math.sin(a1) * length1
    const midY = fromY + Math.cos(a1) * length1
    const a2 = a1 + side * second
    const endX = midX + Math.sin(a2) * length2
    const endY = midY + Math.cos(a2) * length2
    ctx.beginPath()
    ctx.moveTo(fromX, fromY)
    ctx.lineTo(midX, midY)
    ctx.lineTo(endX, endY)
    ctx.stroke()
  }

  // Legs from the hip.
  limb(0, 0, -1, pose.leftLeg, unit * 1.3, unit * 1.3)
  limb(0, 0, 1, pose.rightLeg, unit * 1.3, unit * 1.3)

  // Torso, leaning around the hip.
  const neckX = Math.sin(pose.lean) * unit * 2
  const neckY = -Math.cos(pose.lean) * unit * 2
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.lineTo(neckX, neckY)
  ctx.stroke()

  // Arms from the shoulders, which follow the lean.
  const shoulderX = neckX - Math.sin(pose.lean) * unit * 0.25
  const shoulderY = neckY + Math.cos(pose.lean) * unit * 0.25
  limb(
    shoulderX,
    shoulderY,
    -1,
    pose.leftArm,
    unit * 1.05,
    unit * 0.95,
    pose.lean,
  )
  limb(
    shoulderX,
    shoulderY,
    1,
    pose.rightArm,
    unit * 1.05,
    unit * 0.95,
    pose.lean,
  )

  // Head.
  ctx.beginPath()
  ctx.arc(
    neckX + Math.sin(pose.lean) * unit * 0.6,
    neckY - Math.cos(pose.lean) * unit * 0.6,
    unit * 0.5,
    0,
    2 * Math.PI,
  )
  ctx.fill()
  ctx.restore()
}

// ---------------------------------------------------------------------------
// Panel
// ---------------------------------------------------------------------------

export function DanceParty() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const statusRef = useRef<PlaybackStatus | null>(null)
  // Calls from the latest run; the canvas reads the ref, the list below renders the state.
  const dancesRef = useRef<Dance[]>([])
  const runIdRef = useRef(0)
  const [dances, setDances] = useState<Dance[]>([])

  // Answer fitDance() calls from students' scripts.
  useEffect(
    () =>
      provideApiFunctions(
        {
          fitDance: (args, { runId }) => {
            const dance = parseDance(args)
            if (runId < runIdRef.current) return null // From a run that was replaced.
            if (runId > runIdRef.current) {
              runIdRef.current = runId
              dancesRef.current = []
            }
            dancesRef.current = [...dancesRef.current, dance]
            setDances(dancesRef.current)
            return null
          },
        },
        {
          onScriptRunStarted: (runId) => {
            runIdRef.current = runId
            dancesRef.current = []
            setDances([])
          },
        },
      ),
    [],
  )

  // Follow the playhead.
  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      while (!cancelled) {
        try {
          statusRef.current =
            await requestEarSketch<PlaybackStatus>("getPlaybackStatus")
        } catch {
          // Not inside EarSketch, or no permission: keep the dancer idle.
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, STATUS_POLL_MS),
        )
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

    let frame = 0
    const tick = (time: number) => {
      const { width, height } = canvas.getBoundingClientRect()
      drawFrame(
        ctx,
        width,
        height,
        getClock(statusRef.current, Date.now()),
        dancesRef.current,
        time,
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
    <main className="dance-party">
      <canvas
        ref={canvasRef}
        className="dance-stage"
        role="img"
        aria-label="A dancer performing the moves from fitDance() in time with the song"
      />
      <section className="dance-list">
        {dances.length === 0 ? (
          <p>
            Add <code>fitDance(move, start, end)</code> to your script, then run
            it. Moves: {MOVES.join(", ")}.
          </p>
        ) : (
          <ol>
            {dances.map((dance, index) => (
              <li key={index}>
                <span style={{ color: MOVE_COLORS[dance.move] }}>
                  {dance.move}
                </span>{" "}
                measures {dance.start}–{dance.end}
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  )
}
