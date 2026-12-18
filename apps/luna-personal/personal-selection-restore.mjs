// Renderer memory only. A catalog address identifies a slot, not the card in it.
const snapshotRows = Symbol('selection snapshot rows');

export function selectionRestore(files, previous, local) {
  const rows = new WeakSet(files.values()); // The renderer reuses and clears its files Map.
  function present(id) {
    const file = files.get(id);
    if (!file) return false;
    return local || /^\/storage_internal\//.test(file.href) || previous?.[snapshotRows]?.has(file) === true;
  }
  return {
    selected: new Set((previous?.selected ?? []).filter(present)),
    anchor: present(previous?.anchor) ? previous.anchor : null,
    cursor: present(previous?.cursor?.id) ? previous.cursor : null,
    capture: state => ({...state, [snapshotRows]: rows}),
  };
}
