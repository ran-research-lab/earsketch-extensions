export interface EarSketchRequest {
  fn: string
}

export interface EarSketchErrorResponse {
  error: string
}

export interface PlaybackStatus {
  isPlaying: boolean
  lastChangeTimestamp: number
  /** Playhead position in measures (1-based, fractional). Absent in older EarSketch versions. */
  position?: number
  /** Tempo in BPM at the playhead. Absent in older EarSketch versions. */
  tempo?: number
  /** Wall-clock time (ms since epoch) at which `position` is heard. Absent in older EarSketch versions. */
  timestamp?: number
}

/** What is playing right now, from `getAudioSpectrum`. */
export interface AudioSpectrum {
  /** Loudness of log-spaced frequency bands from low to high, each from 0 to 1. */
  bands: number[]
  /** The current waveform, each sample from -1 to 1. */
  waveform: number[]
}

export interface EarSketchRequestOptions {
  targetOrigin?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function isEarSketchErrorResponse(
  value: unknown,
): value is EarSketchErrorResponse {
  return isRecord(value) && typeof value.error === "string"
}

/**
 * Messages EarSketch sends on its own rather than in answer to a request:
 * the "init" greeting and objects with a `messageType` (theme changes, API calls, ...).
 */
function isEarSketchEvent(rawData: unknown, parsed: unknown) {
  return (
    rawData === "init" ||
    (isRecord(parsed) && typeof parsed.messageType === "string")
  )
}

function parseResponse(data: unknown): unknown {
  if (typeof data !== "string") return data

  try {
    return JSON.parse(data) as unknown
  } catch {
    // Some API functions return an unencoded string directly.
    return data
  }
}

export function requestEarSketch<T>(
  fn: string,
  { targetOrigin = "*" }: EarSketchRequestOptions = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const handleMessage = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        (targetOrigin !== "*" && event.origin !== targetOrigin)
      ) {
        return
      }

      const response = parseResponse(event.data)
      // Not the answer to this request: keep waiting.
      if (isEarSketchEvent(event.data, response)) return

      window.removeEventListener("message", handleMessage)

      if (isEarSketchErrorResponse(response)) {
        reject(new Error(response.error))
        return
      }

      resolve(response as T)
    }

    const request: EarSketchRequest = { fn }

    window.addEventListener("message", handleMessage)
    window.parent.postMessage(JSON.stringify(request), targetOrigin)
  })
}

/** Details of a call from a student's script. */
export interface ApiCallContext {
  /** Increases on every script run; calls from one run share it. */
  runId: number
}

/**
 * Handles one function the extension adds to the EarSketch API. It gets the arguments from the
 * student's script, and what it returns (or resolves to) is returned to the script. Throwing an
 * error shows that error to the student.
 */
export type ApiFunctionHandler = (
  args: unknown[],
  context: ApiCallContext,
) => unknown

export interface ProvideApiFunctionsOptions extends EarSketchRequestOptions {
  /** Called when a student runs a script, before any of its calls arrive. */
  onScriptRunStarted?: (runId: number) => void
}

/**
 * Answer calls to the functions this extension adds to the EarSketch API.
 * List the same functions in the manifest's `api_functions`, and ask for the
 * `provideApiFunctions` permission. Returns a function that stops listening.
 */
export function provideApiFunctions(
  handlers: Record<string, ApiFunctionHandler>,
  { targetOrigin = "*", onScriptRunStarted }: ProvideApiFunctionsOptions = {},
): () => void {
  const reply = (message: object) =>
    window.parent.postMessage(JSON.stringify(message), targetOrigin)

  const handleMessage = (event: MessageEvent) => {
    if (
      event.source !== window.parent ||
      (targetOrigin !== "*" && event.origin !== targetOrigin)
    ) {
      return
    }
    const message = parseResponse(event.data)
    if (!isRecord(message)) return

    if (
      message.messageType === "scriptRunStarted" &&
      typeof message.runId === "number"
    ) {
      onScriptRunStarted?.(message.runId)
      return
    }
    if (message.messageType !== "apiCall") return

    const { id, fn, args, runId } = message
    const handler = typeof fn === "string" ? handlers[fn] : undefined
    if (!handler) {
      reply({
        messageType: "apiResult",
        id,
        error: `Unknown function: ${String(fn)}`,
      })
      return
    }
    Promise.resolve()
      .then(() =>
        handler(Array.isArray(args) ? args : [], {
          runId: typeof runId === "number" ? runId : 0,
        }),
      )
      .then(
        (result) =>
          reply({ messageType: "apiResult", id, result: result ?? null }),
        (err: unknown) =>
          reply({
            messageType: "apiResult",
            id,
            error: err instanceof Error ? err.message : String(err),
          }),
      )
  }

  window.addEventListener("message", handleMessage)
  return () => window.removeEventListener("message", handleMessage)
}
