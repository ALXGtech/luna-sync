export const isGalleryVideo=file=>/\.(mp4|mov|insv|lrv)$/i.test(file.name);

export function galleryDuration(file,seconds=file.duration){
  if(!isGalleryVideo(file)||!Number.isFinite(seconds)||seconds<=0)return '';
  const total=Math.floor(seconds),minutes=Math.floor(total/60),pad=n=>String(n).padStart(2,'0');
  return (minutes>=60?Math.floor(minutes/60)+':'+pad(minutes%60):minutes)+':'+pad(total%60);
}
