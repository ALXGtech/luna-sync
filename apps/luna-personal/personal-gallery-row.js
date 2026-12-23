import {galleryDuration,isGalleryVideo} from './personal-gallery-duration.js';
import {bindScrub} from './personal-gallery-scrub.js';

export function rowArtwork(watch,size,file,local,observe,signal){
  const scene=document.createElement('span'),poster=document.createElement('span');
  scene.className='scene gallery-scene';poster.className='gallery-poster';scene.append(poster);
  watch.querySelector('.scene').replaceWith(scene);
  if(!isGalleryVideo(file)){observe(poster,file);return}
  function duration(seconds){const label=galleryDuration(file,seconds);if(label){file.duration=seconds;scene.dataset.duration=size.dataset.duration=label}}
  duration(file.duration);observe(poster,file,!galleryDuration(file,file.duration)?duration:undefined);bindScrub(scene,file,local,signal,duration);
}
