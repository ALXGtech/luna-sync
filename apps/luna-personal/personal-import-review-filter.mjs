export function classifyImportKind(name) {
  return /\.jpe?g$/i.test(String(name ?? '')) ? 'photo' : 'video'
}

export function createImportReviewFilter(items, isNew) {
  const entries = items.map((item) => ({
    key: item.key,
    name: item.name,
    kind: classifyImportKind(item.name),
  }))
  const byKey = new Map(entries.map((e) => [e.key, e]))
  const counts = {
    photo: entries.filter((e) => e.kind === 'photo').length,
    video: entries.filter((e) => e.kind === 'video').length,
  }
  const activeKinds = new Set(['photo', 'video'])
  const selected = new Set(isNew ? entries.map((e) => e.key) : [])

  function isVisible(key) {
    const entry = byKey.get(key)
    return Boolean(entry && activeKinds.has(entry.kind))
  }

  function setSelected(key, on) {
    if (!byKey.has(key)) return
    if (on && isVisible(key)) selected.add(key)
    else selected.delete(key)
  }

  function toggleKind(kind) {
    if (kind !== 'photo' && kind !== 'video') return
    if (activeKinds.has(kind)) {
      activeKinds.delete(kind)
      for (const entry of entries) {
        if (entry.kind === kind) selected.delete(entry.key)
      }
    } else {
      activeKinds.add(kind)
      if (isNew) {
        for (const entry of entries) {
          if (entry.kind === kind) selected.add(entry.key)
        }
      }
    }
  }

  function selectedKeys() {
    return entries.filter((e) => activeKinds.has(e.kind) && selected.has(e.key)).map((e) => e.key)
  }

  return { counts, activeKinds, selected, isVisible, setSelected, toggleKind, selectedKeys }
}
