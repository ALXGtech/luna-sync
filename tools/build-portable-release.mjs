// Deterministic Windows x64 portable release builder for Luna Sync by ALXGtech.
// Stages a clean machine-neutral LunaSync/ tree from a strict allowlist (single ffmpeg.exe,
// clean dist/assets, MIT LICENSE + THIRD_PARTY_NOTICES.md, zero .personal/ profile or test files),
// verifies every file against payload.json, checks for personal path leaks, and packs the portable ZIP.
import { createReadStream, existsSync } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../../..', import.meta.url))
const dev = join(repo, 'development', 'apps')
const personal = join(dev, 'luna-personal')
const importer = join(dev, 'luna-import')
const runtimeSrc = join(dev, 'release-tools', 'qual3-phcha7xr', 'package', 'desktop-release')

const pkg = JSON.parse(await readFile(join(personal, 'package.json'), 'utf8'))
const version = process.env.LUNA_RELEASE_VERSION || pkg.version || '1.0.0'
const releaseDir = join(repo, 'release', `v${version}`)
const stageRoot = join(releaseDir, 'LunaSync')
const zipPath = join(releaseDir, `LunaSync-v${version}-win64-portable.zip`)
const sumsPath = join(releaseDir, 'SHA256SUMS')

const appRel = join('apps', 'luna-personal')
const impRel = join('apps', 'luna-import')

const requires = createRequire(join(personal, 'package.json'))
const usbManifest = requires.resolve('usb/package.json')
const usbRequires = createRequire(usbManifest)
const runtimeModules = new Map([
  ['ws', requires.resolve('ws/package.json')],
  ['usb', usbManifest],
  ['node-gyp-build', usbRequires.resolve('node-gyp-build/package.json')],
])

const RUNTIME_SCRIPTS = [
  'personal-launch',
  'personal-import',
  'personal-destinations',
  'personal-registry',
  'personal-favorite-proof',
  'personal-save-review',
  'personal-partials',
  'personal-queue-actions',
  'personal-queue-cancel',
  'personal-queue-space',
  'personal-camera-review',
  'personal-recycle-restore',
]

const BANNED_PATTERNS = [
  /C:\\Users\\[^\\]+\\Videos\\/i,
  /C:\/Users\/[^/]+\/Videos\//i,
  ...(process.env.LUNA_EXTRA_BANNED_REGEX
    ? process.env.LUNA_EXTRA_BANNED_REGEX.split('|').filter(Boolean).map((p) => new RegExp(p, 'i'))
    : []),
]

const MIT_LICENSE_TEXT = `MIT License

Copyright (c) 2026 ALXGtech

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

async function fingerprint(filePath) {
  const s = await lstat(filePath)
  if (!s.isFile() || s.isSymbolicLink()) throw Error(`Not a regular file: ${filePath}`)
  const h = createHash('sha256')
  for await (const block of createReadStream(filePath)) h.update(block)
  return { bytes: s.size, sha256: h.digest('hex') }
}

async function scanForLeaks(rootDir) {
  const textExt = /\.(?:html|js|mjs|cjs|css|json|md|txt|cmd|mts|ts|ps1)$/i
  const hits = []
  async function walk(dir) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name)
      if (ent.isDirectory()) {
        if (ent.name === 'electron44') continue
        await walk(full)
      } else if (ent.isFile() && textExt.test(ent.name)) {
        const body = await readFile(full, 'utf8')
        for (const rx of BANNED_PATTERNS) {
          if (rx.test(body)) hits.push(`${relative(rootDir, full)} matched ${rx}`)
        }
      }
    }
  }
  await walk(rootDir)
  if (hits.length) throw Error(`Personal leak detected in portable stage:\n${hits.join('\n')}`)
}

async function main() {
  await mkdir(releaseDir, { recursive: true })
  await rm(stageRoot, { recursive: true, force: true })
  await rm(zipPath, { force: true })
  await mkdir(stageRoot, { recursive: true })

  const entries = {}
  const out = (rel) => join(stageRoot, rel)
  async function record(dest) {
    entries[relative(stageRoot, dest).replaceAll('\\', '/')] = await fingerprint(dest)
  }
  async function copy(src, rel) {
    const s = await lstat(src)
    const dest = out(rel)
    if (s.isSymbolicLink()) throw Error(`Linked payload input: ${src}`)
    if (s.isDirectory()) {
      for (const name of (await readdir(src)).sort()) {
        if (name === '.bin') continue
        await copy(join(src, name), join(rel, name))
      }
    } else if (s.isFile()) {
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(src, dest)
      await record(dest)
    } else {
      throw Error(`Invalid payload input: ${src}`)
    }
  }

  // 1. Root launcher, docs, licenses
  await copy(join(personal, 'resources', 'LunaSync.exe'), 'LunaSync.exe')
  const launcherDest = out('Launch LunaSync.cmd')
  const launcherTpl = await readFile(join(dev, 'release-tools', 'lunasync-launcher.cmd'), 'utf8')
  await writeFile(launcherDest, launcherTpl.replace(/\r?\n/g, '\r\n'))
  await record(launcherDest)
  await copy(join(dev, 'release-tools', 'lunasync-readme.md'), 'README.md')
  await copy(join(repo, 'docs', 'THIRD_PARTY_NOTICES.md'), 'THIRD_PARTY_NOTICES.md')
  const licenseDest = out('LICENSE')
  await writeFile(licenseDest, MIT_LICENSE_TEXT, 'utf8')
  await record(licenseDest)

  // 2. Runtime Node + Electron + minimal node_modules
  await copy(join(runtimeSrc, 'node.exe'), 'runtime/node.exe')
  for (const [name, pkgJson] of runtimeModules.entries()) {
    await copy(dirname(pkgJson), join(appRel, 'node_modules', name))
  }

  // 3. Clean luna-personal build artifacts (single ffmpeg/ffprobe copy, zero stale dist chunks)
  const electron44Src = [
    join(personal, '.npm-cache', 'electron44'),
    join(repo, 'LunaSync', 'apps', 'luna-personal', '.npm-cache', 'electron44'),
  ].find((candidate) => existsSync(candidate))
  if (!electron44Src) {
    throw Error('electron44 runtime not found in development/apps/luna-personal/.npm-cache or LunaSync/apps/luna-personal/.npm-cache')
  }
  await copy(electron44Src, join(appRel, '.npm-cache', 'electron44'))

  for (const rel of [
    'dist',
    'dist-electron',
    'build/icon.png',
    'build/icon.ico',
    'LICENSE',
    'resources/personal-local-delete.exe',
    'resources/vcam/LunaSyncVirtualCam.dll',
    'resources/vcam/LunaSyncFrameFeeder.exe',
    'scripts/PersonalWifi.exe',
  ]) {
    await copy(join(personal, rel), join(appRel, rel))
  }
  for (const name of RUNTIME_SCRIPTS) {
    await copy(join(personal, 'scripts', `${name}.mjs`), join(appRel, 'scripts', `${name}.mjs`))
  }
  for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
    await copy(join(runtimeSrc, exe), join(appRel, 'resources', 'ffmpeg', exe))
  }
  const pkgDest = out(join(appRel, 'package.json'))
  await writeFile(
    pkgDest,
    JSON.stringify(
      {
        name: 'luna-sync',
        productName: 'Luna Sync',
        version,
        type: pkg.type,
        main: pkg.main,
        private: true,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  )
  await record(pkgDest)

  // 4. Clean luna-import sources + PartialGuard
  for (const file of (await readdir(join(importer, 'src'))).sort()) {
    if (file.endsWith('.mts') && !file.endsWith('-cli.mts') && file !== 'cli.mts') {
      await copy(join(importer, 'src', file), join(impRel, 'src', file))
    }
  }
  await copy(join(importer, 'desktop-release', 'PartialGuard.exe'), join(impRel, 'desktop-release', 'PartialGuard.exe'))

  // 5. Write and verify payload.json + leak scan
  const manifestPath = out('payload.json')
  await writeFile(manifestPath, JSON.stringify(entries, null, 2) + '\n', 'utf8')
  for (const [file, expected] of Object.entries(entries)) {
    const actual = await fingerprint(join(stageRoot, file))
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) {
      throw Error(`Payload verification mismatch: ${file}`)
    }
  }
  await scanForLeaks(stageRoot)
  console.log(`Staged & verified ${Object.keys(entries).length} files in ${stageRoot} (0 personal leaks)`)

  // 6. Pack deterministic portable ZIP (with top-level LunaSync/ folder inside archive)
  const psScript = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${stageRoot.replace(/'/g, "''")}', '${zipPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  ].join('; ')
  execFileSync('powershell.exe', ['-NoProfile', '-Command', psScript], { stdio: 'inherit' })

  const zipHash = await fingerprint(zipPath)
  const zipMb = (zipHash.bytes / (1024 * 1024)).toFixed(1)
  await writeFile(sumsPath, `${zipHash.sha256}  ${relative(releaseDir, zipPath)}\n`, 'utf8')
  console.log(`PORTABLE_ZIP_OK path=${zipPath} sizeMB=${zipMb} sha256=${zipHash.sha256}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
