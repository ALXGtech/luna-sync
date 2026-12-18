import {spawn} from 'node:child_process';
import {existsSync,mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url)), home=join(root,'.personal');
const dir=name=>{const p=join(home,name);mkdirSync(p,{recursive:true});return p};
const bundledFfmpeg=join(root,'resources','ffmpeg','ffmpeg.exe');
const ffmpegBin=existsSync(bundledFfmpeg)?bundledFfmpeg:join(root,'.npm-cache','ffmpeg.exe');
// Keep Windows known folders (including Desktop) in the real user profile.
// Electron data, application settings and temp files remain project-local.
const env={...process.env,APPDATA:dir('roaming'),LOCALAPPDATA:dir('local'),TEMP:dir('temp'),TMP:dir('temp'),LUNA_PERSONAL_HOME:dir('profile'),LUNA_DISABLE_MODEL_PREFETCH:'1',FFMPEG_BIN:ffmpegBin};
env.LUNA_PERSONAL_WIFI='1';env.LUNA_PERSONAL_NODE=process.execPath;delete env.LUNA_E2E_USER_DATA_DIR;delete env.ELECTRON_RUN_AS_NODE;
const child=spawn(join(root,'.npm-cache','electron44','electron.exe'),['--user-data-dir='+env.LUNA_PERSONAL_HOME,'.'],{cwd:root,env,stdio:'inherit'});
child.on('error',e=>{console.error(e.message);process.exitCode=1});child.on('exit',code=>{process.exitCode=code??1});
