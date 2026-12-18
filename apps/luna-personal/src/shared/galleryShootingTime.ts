export function filenameShootingTime(name: string): string {
  const match = /_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)(?=[_.])/.exec(name)
  if (!match) return ''
  const [, year, month, day, hour, minute, second] = match
  const stamp = `${year}-${month}-${day}T${hour}:${minute}:${second}`
  const date = new Date(stamp + 'Z')
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(stamp) ? stamp.replace('T', ' ') : ''
}

export function galleryShootingTime(file: {name: string; capturedAt?: string | null}): string {
  const stamp = file.capturedAt
  const date = stamp && /^\d{4}-\d\d-\d\dT/.test(stamp) ? new Date(stamp) : null
  return date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 19).replace('T', ' ') : filenameShootingTime(file.name)
}
