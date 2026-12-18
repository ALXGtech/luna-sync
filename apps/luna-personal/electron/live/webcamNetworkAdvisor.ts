import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type WebcamNetworkStatus =
  | 'ready-wired'
  | 'ready-dual-wifi'
  | 'single-wifi-warning'
  | 'no-wifi-warning'

export interface WebcamNetworkAdvice {
  status: WebcamNetworkStatus
  wifiCount: number
  wiredCount: number
  badgeText: string
  tooltip: string
  bannerText: string | null
}

export interface NetworkInterfaceLike {
  address: string
  family: string | number
  internal: boolean
}

export type WifiAdapterInput =
  | string
  | {
      adapter?: string | null
      label?: string | null
      problem?: string | null
    }

export interface InspectWebcamNetworkOptions {
  helperPath?: string
  osInterfaces?: Record<string, readonly NetworkInterfaceLike[] | undefined>
  wifiAdapters?: readonly WifiAdapterInput[] | null
}

const VIRTUAL_ADAPTER_RE =
  /tap|tun|vpn|vethernet|hyper-v|wsl|vmware|virtualbox|zerotier|tailscale|wireguard|bluetooth|loopback|nordlynx|clash|mihomo/i

const WIFI_NAME_RE = /wi-?fi|wlan|wireless/i

const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/

function isUsableWiredIpv4(entry: NetworkInterfaceLike): boolean {
  if (!entry || entry.internal) return false
  if (entry.family !== 'IPv4' && entry.family !== 4) return false
  const addr = typeof entry.address === 'string' ? entry.address.trim() : ''
  if (!IPV4_RE.test(addr)) return false
  if (addr.startsWith('127.') || addr.startsWith('169.254.') || addr.startsWith('192.168.42.') || addr.startsWith('0.')) {
    return false
  }
  return true
}

function extractPhysicalWifi(wifiAdapters: readonly WifiAdapterInput[]): Array<{ key: string; label: string }> {
  const seen = new Set<string>()
  const result: Array<{ key: string; label: string }> = []
  for (const item of wifiAdapters) {
    const label = (typeof item === 'string' ? item : item?.label ?? '').trim()
    const adapter = (typeof item === 'string' ? '' : item?.adapter ?? '').trim()
    if (!label && !adapter) continue
    if (label && VIRTUAL_ADAPTER_RE.test(label)) continue
    const key = (adapter || label).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push({ key, label })
  }
  return result
}

export function classifyWebcamNetwork(
  osInterfaces: Record<string, readonly NetworkInterfaceLike[] | undefined>,
  wifiAdapters?: readonly WifiAdapterInput[] | null,
): WebcamNetworkAdvice {
  const knownWifiLabels = new Set<string>()
  let wifiCount = 0

  if (Array.isArray(wifiAdapters)) {
    const physicalWifi = extractPhysicalWifi(wifiAdapters)
    wifiCount = physicalWifi.length
    for (const entry of physicalWifi) {
      if (entry.label) knownWifiLabels.add(entry.label.toLowerCase())
    }
  } else {
    for (const [name, entries] of Object.entries(osInterfaces ?? {})) {
      if (!entries || entries.length === 0) continue
      if (VIRTUAL_ADAPTER_RE.test(name)) continue
      if (!WIFI_NAME_RE.test(name)) continue
      if (entries.some((e) => e && !e.internal)) {
        wifiCount += 1
        knownWifiLabels.add(name.toLowerCase())
      }
    }
  }

  let wiredCount = 0
  for (const [name, entries] of Object.entries(osInterfaces ?? {})) {
    if (!entries || entries.length === 0) continue
    if (VIRTUAL_ADAPTER_RE.test(name)) continue
    if (knownWifiLabels.has(name.toLowerCase()) || WIFI_NAME_RE.test(name)) continue
    if (entries.some(isUsableWiredIpv4)) {
      wiredCount += 1
    }
  }

  if (wifiCount === 0) {
    return {
      status: 'no-wifi-warning',
      wifiCount,
      wiredCount,
      badgeText: 'No Wi-Fi',
      tooltip: 'No Wi-Fi adapter detected. Luna Ultra live webcam streams over Wi-Fi only (USB-C supports file transfer only).',
      bannerText: 'No Wi-Fi adapter detected. Luna Ultra live webcam streams over Wi-Fi only (USB-C supports file transfer only) - plug in a USB Wi-Fi adapter.',
    }
  }

  if (wiredCount >= 1) {
    return {
      status: 'ready-wired',
      wifiCount,
      wiredCount,
      badgeText: 'Wi-Fi OK',
      tooltip: 'Ethernet keeps internet active while Luna Ultra streams over Wi-Fi.',
      bannerText: null,
    }
  }

  if (wifiCount >= 2) {
    return {
      status: 'ready-dual-wifi',
      wifiCount,
      wiredCount,
      badgeText: 'Wi-Fi OK',
      tooltip: 'Multiple Wi-Fi adapters detected: a second Wi-Fi adapter can keep internet active while Luna Ultra streams over Wi-Fi.',
      bannerText: null,
    }
  }

  return {
    status: 'single-wifi-warning',
    wifiCount,
    wiredCount,
    badgeText: 'Single Wi-Fi',
    tooltip: 'Single Wi-Fi adapter and no active Ethernet detected. Connecting to Luna Ultra will disconnect internet.',
    bannerText: 'Single Wi-Fi adapter detected: connecting to Luna Ultra will disconnect internet. For online calls, use Ethernet or plug in a second USB Wi-Fi adapter (Luna Ultra USB-C supports file transfer only, not live video).',
  }
}

async function readWindowsWifiInventory(helperPath: string): Promise<WifiAdapterInput[] | null> {
  if (process.platform !== 'win32' || !helperPath || !existsSync(helperPath)) {
    return null
  }
  try {
    const { stdout } = await execFileAsync(helperPath, ['--inventory'], {
      windowsHide: true,
      timeout: 6000,
      env: { ...process.env, LUNA_PERSONAL_WIFI: '1' },
    })
    const parsed = JSON.parse(stdout.trim())
    return Array.isArray(parsed) ? (parsed as WifiAdapterInput[]) : null
  } catch {
    return null
  }
}

function defaultHelperPath(): string {
  try {
    return path.resolve(fileURLToPath(new URL('../../scripts/PersonalWifi.exe', import.meta.url)))
  } catch {
    return ''
  }
}

export async function inspectWebcamNetwork(
  options: InspectWebcamNetworkOptions = {},
): Promise<WebcamNetworkAdvice> {
  try {
    const ifaces = options.osInterfaces ?? networkInterfaces()
    const wifiAdapters =
      options.wifiAdapters !== undefined
        ? options.wifiAdapters
        : await readWindowsWifiInventory(options.helperPath ?? defaultHelperPath())
    return classifyWebcamNetwork(ifaces, wifiAdapters)
  } catch {
    return {
      status: 'ready-wired',
      wifiCount: 1,
      wiredCount: 1,
      badgeText: 'Wi-Fi OK',
      tooltip: 'Network adapter check unavailable; Wi-Fi webcam remains enabled.',
      bannerText: null,
    }
  }
}
