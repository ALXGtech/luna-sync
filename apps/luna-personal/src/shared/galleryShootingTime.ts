export function filenameShootingTime(name: string): string {
  const match = /_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(?=[_.])/.exec(name)
  if (!match) return ''
  const [, year, month, day, hour, minute, second] = match
  const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}`
  const date = new Date(stamp + 'Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(stamp) ? stamp.replace('T', ' ') : ''
}

export function formatLocalDateTime(date: Date, withSeconds = false): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return withSeconds ? `${base}:${pad(date.getSeconds())}` : base
}

export function galleryShootingTime(file: {name: string; capturedAt?: string | null}): string {
  const fromName = filenameShootingTime(file.name)
  if (fromName) return fromName
  const stamp = file.capturedAt
  const date = stamp && /^\d{4}-\d\d-\d\dT/.test(stamp) ? new Date(stamp) : null
  return date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace('T', ' ') : ''
}

export function formatClipLocalTime(file: {name?: string; capturedAt?: string | null}): string {
  const fromName = file.name ? filenameShootingTime(file.name) : ''
  if (fromName) return fromName.slice(0, 16)
  const stamp = file.capturedAt
  if (!stamp || typeof stamp !== 'string') return ''
  const date = /^\d{4}-\d\d-\d\dT/.test(stamp) ? new Date(stamp) : null
  return date && Number.isFinite(date.getTime()) ? formatLocalDateTime(date, false) : ''
}
