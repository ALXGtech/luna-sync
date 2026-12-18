import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function probeFrameIndex(binary: string, cachedPath: string, signal?: AbortSignal): Promise<number[]> {
  const { stdout, stderr } = await run(binary, [
    '-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
    '-select_streams', 'V', '-show_frames', '-show_entries',
    'frame=pts:stream=time_base:format=start_time', '-of', 'json', '-i', cachedPath,
  ], { windowsHide: true, timeout: 60000, maxBuffer: 32 * 1024 * 1024, signal })
  const { frames, streams, format } = JSON.parse(stdout)
  // Only seek on an unambiguous HTML media timeline. Never repair a broken index.
  if (stderr || streams?.length !== 1 || !frames?.length || format?.start_time !== '0.000000') throw Error('Frame times unavailable')
  const [num, den] = String(streams[0].time_base).split('/').map(Number)
  if (!(num > 0 && den > 0)) throw Error('Invalid time base')
  let previous = -1
  return frames.map(({ pts }: { pts: number }) => {
    const time = pts * num / den
    if (!Number.isSafeInteger(pts) || !Number.isFinite(time) || time < 0 || time <= previous) throw Error('Invalid frame time')
    previous = time
    return time
  })
}
