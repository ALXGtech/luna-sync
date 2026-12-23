import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

export const REMOTE_DURATIONS_FILENAME = 'remote-durations.json'

const MAX_ENTRIES = 4096
const SAVE_DEBOUNCE_MS = 150

interface DirState {
  loaded: boolean
  loadPromise: Promise<Map<string, number>> | null
  map: Map<string, number>
  timer: ReturnType<typeof setTimeout> | null
  writeChain: Promise<void>
  epoch: number
}

const states = new Map<string, DirState>()

function isValidDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function getState(previewsDir: string): { dir: string; state: DirState } {
  const dir = path.resolve(previewsDir)
  let state = states.get(dir)
  if (!state) {
    state = {
      loaded: false,
      loadPromise: null,
      map: new Map(),
      timer: null,
      writeChain: Promise.resolve(),
      epoch: 0,
    }
    states.set(dir, state)
  }
  return { dir, state }
}

function enforceCap(map: Map<string, number>): void {
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

async function ensureLoaded(dir: string, state: DirState): Promise<void> {
  if (state.loaded) return
  if (state.loadPromise) {
    await state.loadPromise
    return
  }
  const startEpoch = state.epoch
  const target = path.join(dir, REMOTE_DURATIONS_FILENAME)
  const load = (async () => {
    const next = new Map<string, number>()
    try {
      const raw = await fs.readFile(target, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (key && isValidDuration(value)) next.set(key, value)
        }
        enforceCap(next)
      }
    } catch { /* Missing or corrupt duration cache starts empty. */ }
    if (state.epoch === startEpoch) {
      for (const [key, value] of state.map) {
        next.set(key, value)
      }
      enforceCap(next)
      state.map = next
      state.loaded = true
    }
    return state.map
  })().finally(() => {
    if (state.loadPromise === load) state.loadPromise = null
  })
  state.loadPromise = load
  await load
}

async function flushWrite(dir: string, state: DirState, writeEpoch: number): Promise<void> {
  if (state.epoch !== writeEpoch) return
  const payload = JSON.stringify(Object.fromEntries(state.map))
  const target = path.join(dir, REMOTE_DURATIONS_FILENAME)
  const tmp = path.join(dir, `${REMOTE_DURATIONS_FILENAME}.tmp.${randomUUID()}`)
  try {
    await fs.mkdir(dir, { recursive: true })
    if (state.epoch !== writeEpoch) return
    await fs.writeFile(tmp, payload, 'utf8')
    if (state.epoch !== writeEpoch) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      return
    }
    await fs.rename(tmp, target)
  } catch {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

export async function loadRemoteDurations(previewsDir: string): Promise<Map<string, number>> {
  const { dir, state } = getState(previewsDir)
  await ensureLoaded(dir, state)
  return new Map(state.map)
}

export async function getRemoteDuration(previewsDir: string, key: string): Promise<number | undefined> {
  if (!key) return undefined
  const { dir, state } = getState(previewsDir)
  await ensureLoaded(dir, state)
  return state.map.get(key)
}

export async function setRemoteDuration(previewsDir: string, key: string, seconds: number): Promise<void> {
  if (!key || !isValidDuration(seconds)) return
  const { dir, state } = getState(previewsDir)
  const startEpoch = state.epoch
  await ensureLoaded(dir, state)
  if (state.epoch !== startEpoch) return
  if (!state.map.has(key) && state.map.size >= MAX_ENTRIES) {
    const oldest = state.map.keys().next().value
    if (oldest !== undefined) state.map.delete(oldest)
  }
  state.map.set(key, seconds)
  if (!state.timer) {
    const writeEpoch = state.epoch
    state.timer = setTimeout(() => {
      state.timer = null
      if (state.epoch !== writeEpoch) return
      state.writeChain = state.writeChain.then(
        () => flushWrite(dir, state, writeEpoch),
        () => flushWrite(dir, state, writeEpoch),
      )
    }, SAVE_DEBOUNCE_MS)
    state.timer.unref?.()
  }
}

export async function clearRemoteDurations(previewsDir: string): Promise<number> {
  const { dir, state } = getState(previewsDir)
  state.epoch += 1
  if (state.timer) {
    clearTimeout(state.timer)
    state.timer = null
  }
  state.map.clear()
  state.loaded = true
  state.loadPromise = null
  await state.writeChain

  let reclaimed = 0
  const target = path.join(dir, REMOTE_DURATIONS_FILENAME)
  try {
    const st = await fs.lstat(target)
    if (st.isFile()) {
      await fs.rm(target, { force: true })
      reclaimed += st.size
    }
  } catch { /* Store file already absent. */ }

  try {
    const tmpPrefix = `${REMOTE_DURATIONS_FILENAME}.tmp.`
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(tmpPrefix)) continue
      const full = path.join(dir, entry.name)
      try {
        const st = await fs.lstat(full)
        if (st.isFile()) {
          await fs.rm(full, { force: true })
          reclaimed += st.size
        }
      } catch { /* Ignore vanished temp file. */ }
    }
  } catch { /* Preview dir may not exist yet. */ }

  return reclaimed
}
