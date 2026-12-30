const { app, BrowserWindow, shell, ipcMain, dialog } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const ffmpegPath = require('ffmpeg-static');

function resolveFfmpegExecutable() {
  const candidates = [];
  if (app.isPackaged) candidates.push(path.join(process.resourcesPath, 'ffmpeg', 'ffmpeg'));
  if (ffmpegPath) {
    // Native binaries are unpacked outside app.asar and must be spawned from that real path.
    candidates.push(ffmpegPath.split(path.sep + 'app.asar' + path.sep).join(path.sep + 'app.asar.unpacked' + path.sep));
    candidates.push(ffmpegPath);
  }
  if (app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', 'ffmpeg'));
  }
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      }
    } catch (_) { /* Try the next candidate. */ }
  }
  throw new Error('No se encontró un ejecutable FFmpeg válido. Reinstala AudioConverter con una compilación actualizada.');
}

const FORMATS = {
  wav24: { ext: 'wav', codec: 'pcm_s24le' },
  wav32: { ext: 'wav', codec: 'pcm_f32le' },
  wav16: { ext: 'wav', codec: 'pcm_s16le' },
  mp3: { ext: 'mp3', codec: 'libmp3lame', extra: ['-b:a', '320k'] },
  flac: { ext: 'flac', codec: 'flac' },
  ogg: { ext: 'ogg', codec: 'libvorbis', extra: ['-q:a', '8'] },
  m4a: { ext: 'm4a', codec: 'aac', extra: ['-b:a', '320k'], mux: 'ipod' },
  opus: { ext: 'opus', codec: 'libopus', extra: ['-b:a', '192k'] },
  aiff: { ext: 'aiff', codec: 'pcm_s24be' }
};

function makeFilters(_sampleRate, tempoRatio, semitones) {
  const pitch = Math.pow(2, semitones / 12);
  if (Math.abs(semitones) < 0.0001 && Math.abs(tempoRatio - 1) < 0.0001) return '';
  // Rubber Band performs pitch-shifting and time-stretching independently,
  // preserving duration/pitch relationships without the crude asetrate trick.
  return [
    'rubberband=tempo=' + tempoRatio.toFixed(8),
    'pitch=' + pitch.toFixed(10),
    'transients=mixed',
    'detector=compound',
    'phase=laminar',
    'window=long',
    'smoothing=on',
    'formant=preserved',
    'pitchq=quality',
    'channels=together'
  ].join(':');
}

function runFfmpeg(inputPath, outputPath, opts) {
  return new Promise((resolve, reject) => {
    let executable;
    try { executable = resolveFfmpegExecutable(); }
    catch (error) { return reject(error); }
    if (!inputPath || !path.isAbsolute(inputPath) || !fs.existsSync(inputPath)) return reject(new Error('No se puede acceder al audio de origen.'));
    const format = FORMATS[opts.format];
    if (!format) return reject(new Error('Formato de exportación no admitido.'));
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', inputPath, '-vn'];
    const filters = makeFilters(opts.sampleRate, opts.tempoRatio, opts.pitchSemitones);
    if (filters) args.push('-af', filters);
    args.push('-c:a', format.codec);
    if (format.extra) args.push(...format.extra);
    if (format.mux) args.push('-f', format.mux);
    args.push(outputPath);
    const child = spawn(executable, args, { windowsHide: true });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    child.once('error', error => reject(new Error('No se pudo iniciar FFmpeg (' + executable + '): ' + error.message)));
    child.once('close', code => {
      if (code === 0 && fs.existsSync(outputPath)) resolve(outputPath);
      else reject(new Error(stderr.trim() || 'FFmpeg terminó con código ' + code));
    });
  });
}

function validateOptions(o) {
  if (!o || !Number.isFinite(o.sampleRate) || o.sampleRate < 8000 || o.sampleRate > 384000) throw new Error('Frecuencia de muestreo inválida.');
  const tempoRatio = Number(o.tempoRatio);
  const pitchSemitones = Number(o.pitchSemitones);
  if (!Number.isFinite(tempoRatio) || tempoRatio < 0.1 || tempoRatio > 10) throw new Error('Cambio de velocidad fuera del rango permitido.');
  if (!Number.isInteger(pitchSemitones) || pitchSemitones < -12 || pitchSemitones > 12) throw new Error('Cambio de tonalidad fuera del rango permitido.');
  return { sampleRate: Math.round(o.sampleRate), tempoRatio, pitchSemitones, format: o.format };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100, height: 820, minWidth: 760, minHeight: 620,
    title: 'AudioConverter', backgroundColor: '#0b0b10', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.loadFile(path.join(__dirname, '..', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

ipcMain.handle('audio:preview', async (_event, payload) => {
  const opts = validateOptions({ ...payload, format: 'wav32' });
  const output = path.join(os.tmpdir(), 'audioconverter-preview-' + Date.now() + '.wav');
  await runFfmpeg(payload.inputPath, output, opts);
  return { path: output, url: pathToFileURL(output).href };
});

ipcMain.handle('audio:export', async (_event, payload) => {
  const opts = validateOptions(payload);
  const format = FORMATS[opts.format];
  if (!format) throw new Error('Formato no admitido.');
  const choice = await dialog.showSaveDialog({
    title: 'Exportar audio',
    defaultPath: path.join(app.getPath('downloads'), (payload.defaultName || 'AudioConverter') + '.' + format.ext),
    filters: [{ name: format.ext.toUpperCase(), extensions: [format.ext] }]
  });
  if (choice.canceled || !choice.filePath) return { cancelled: true };
  await runFfmpeg(payload.inputPath, choice.filePath, opts);
  return { cancelled: false, path: choice.filePath };
});

app.whenReady().then(() => {
  app.setName('AudioConverter');
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
