export function previewFailure(reason,code){
  const text=String(reason?.message??reason??'');
  const denied=/(?:HTTP |media-access-denied-)(401|403)\b/.exec(text);
  if(denied)return `Camera denied access (HTTP ${denied[1]})`;
  if(/HTTP 404|not found on camera/i.test(text))return 'File not found on camera';
  if(/not-jpeg/.test(text)||!text&&(code===3||code===4))return 'Cannot decode this file';
  return text.replace(/^Error invoking remote method '[^']+': Error: /,'')||'Media read interrupted';
}
