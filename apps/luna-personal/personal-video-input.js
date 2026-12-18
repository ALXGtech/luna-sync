// Pointer capture keeps a pan alive outside the viewport. Only releases that
// still hit the same video qualify for the ensuing native click sequence.
export function videoInput(view, togglePlayback, toggleFullscreen) {
  let released, first, pair;
  view.onclick = event => {
    const video = released;
    released = pair = null;
    if (!video || video !== event.target || event.button !== 0) {first = null; return}
    if (event.detail === 2 && first?.video === video) {
      pair = first;
    } else {
      first = {video, paused: video.paused};
      togglePlayback();
    }
  };
  view.ondblclick = event => {
    const start = pair;
    first = pair = null;
    if (!start || start.video !== event.target || !view.contains(start.video)) return;
    event.preventDefault();
    if (start.video.paused !== start.paused) togglePlayback();
    toggleFullscreen();
  };
  return video => {released = video};
}
