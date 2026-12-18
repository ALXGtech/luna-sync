import { app } from 'electron'
import { tmpdir } from 'node:os'
import { ViewerScratch } from './viewerScratch.ts'
import { hasSpaceForReserve } from './cacheBudgetCore.ts'

function personalSession() {
  if (!process.env.LUNA_PERSONAL_HOME) return null
  const session = new ViewerScratch(tmpdir(), undefined, needed => hasSpaceForReserve(tmpdir(), needed))
  const recovery = session.reap().catch(error => console.warn('Viewer scratch recovery skipped', error))
  let closing: Promise<void> | undefined
  let finished = false
  app.on('before-quit', event => {
    if (finished) return
    event.preventDefault()
    closing ??= Promise.all([session.close(), recovery]).then(() => {}, error => {
      console.warn('Viewer scratch cleanup deferred', error)
    }).finally(() => {
      // Let Electron unwind the canceled quit before starting the final one.
      setImmediate(() => { finished = true; app.quit() })
    })
  })
  return session
}

export const personalViewer = personalSession()
