// Display vocabulary for the shared metadata service, including existing cache entries.
// Embedded tag names and values are media data, not UI copy.
const groups = new Map(Object.entries({
  文件:'File', file:'File', 视频:'Video', 音频:'Audio', 容器:'Container',
  ifd0:'TIFF / IFD0', ifd1:'Thumbnail / IFD1', '缩略图 / IFD1':'Thumbnail / IFD1',
  interop:'Interoperability', 互操作信息:'Interoperability', icc:'ICC color profile',
  'ICC 色彩配置':'ICC color profile', exif:'EXIF', gps:'GPS', xmp:'XMP', jfif:'JFIF', ihdr:'IHDR',
}));

const fields = new Map(Object.entries({
  文件大小:'File size', 分辨率:'Resolution', 帧率:'Frame rate', 时长:'Duration',
  视频编码:'Video codec', 编码描述:'Codec description', 编码配置:'Codec profile', 封装标识:'Codec tag',
  像素格式:'Pixel format', 采样宽高比:'Sample aspect ratio', 显示宽高比:'Display aspect ratio',
  色彩范围:'Color range', 色彩空间:'Color space', 色彩传输:'Color transfer', 色彩原色:'Color primaries',
  色度位置:'Chroma location', 平均帧率:'Average frame rate', 原始帧率:'Nominal frame rate',
  帧数:'Frame count', 码率:'Bitrate', 音频编码:'Audio codec', 采样率:'Sample rate',
  声道数:'Channels', 声道布局:'Channel layout', 采样位深:'Bits per sample',
  格式:'Format', 格式标识:'Format name', 轨道数:'Stream count', 总码率:'Total bitrate',
  编号:'ID', 开始:'Start', 结束:'End', 标题:'Title',
}));

const trailerFields = new Map(Object.entries({
  SerialNumber:'Serial number', FirmwareVersion:'Firmware', CameraMode:'Camera mode',
  ColorProfile:'Color profile', GammaMode:'Gamma mode', WhiteBalance:'White balance',
  ExposureMode:'Exposure mode', Shutter:'Exposure time', FrameRate:'Frame rate',
  FrameCount:'Frame count', CaptureDate:'Capture date', LUTLevel:'LUT level', LUTFilter:'LUT filter',
}));

export function groupLabel(name) {
  return groups.get(name) ?? name.replace(/^章节 (\d+)$/, 'Chapter $1');
}

export function displayEntry(name, {key, value}) {
  if (name === '文件' && key === '文件大小') return ['File size', value];
  if (/trailer|supplementary shooting tags/i.test(name)) return [trailerFields.get(key) ?? key, value];
  if (!['视频','音频','容器'].includes(name) && !/^章节 \d+$/.test(name)) return [key, value];
  const track = name === '音频' && /^轨道 (\d+) /.exec(key);
  const prefix = track ? `Track ${track[1]} ` : '';
  const field = track ? key.slice(track[0].length) : key;
  if (field.startsWith('标签 · ')) return [`${prefix}Tag · ${field.slice(5)}`, value];
  if (field.startsWith('附加信息 · ')) {
    const type = field.slice(7);
    return [type === '附加信息' ? 'Side data' : `Side data · ${type}`, value];
  }
  const seconds = (name === '音频' && field === '时长') || (/^章节 \d+$/.test(name) && ['开始','结束'].includes(field));
  return [prefix + (fields.get(field) ?? field), seconds ? value.replace(/ 秒$/, ' s') : value];
}
