const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const bundledFfmpeg = process.env.AUDIOCONVERTER_FFMPEG;
const ffmpeg = bundledFfmpeg || require('ffmpeg-static');

if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('FFmpeg binary missing');

function filters(_rate, tempo, semi) {
  if (Math.abs(tempo - 1) < 0.0001 && !semi) return '';
  const pitch = Math.pow(2, semi / 12);
  return 'rubberband=tempo=' + tempo.toFixed(8) + ':pitch=' + pitch.toFixed(10) +
    ':transients=mixed:detector=compound:phase=laminar:window=long:smoothing=on:formant=preserved:pitchq=quality:channels=together';
}
function run(args) {
  const result = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr || 'FFmpeg smoke test failed');
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audioconverter-test-'));
try {
  const input = path.join(dir, 'source.wav');
  run(['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=44100', '-c:a', 'pcm_s24le', input]);
  const filterList = spawnSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8' });
  if (filterList.status !== 0 || !/rubberband/.test(filterList.stdout + filterList.stderr)) {
    throw new Error('The packaged FFmpeg must include the Rubber Band filter for high-quality pitch shifting.');
  }
  const af = filters(44100, 1.25, 3);
  const formats = [
    ['wav24', 'wav', 'pcm_s24le', []],
    ['wav32', 'wav', 'pcm_f32le', []],
    ['wav16', 'wav', 'pcm_s16le', []],
    ['mp3', 'mp3', 'libmp3lame', ['-b:a', '320k']],
    ['flac', 'flac', 'flac', []],
    ['ogg', 'ogg', 'libvorbis', ['-q:a', '8']],
    ['m4a', 'm4a', 'aac', ['-b:a', '320k', '-f', 'ipod']],
    ['opus', 'opus', 'libopus', ['-b:a', '192k']],
    ['aiff', 'aiff', 'pcm_s24be', []]
  ];
  for (const [name, ext, codec, extra] of formats) {
    const output = path.join(dir, name + '.' + ext);
    run(['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-af', af, '-c:a', codec, ...extra, output]);
    if (!fs.existsSync(output) || fs.statSync(output).size < 128) throw new Error(name + ' output is empty');
    run(['-hide_banner', '-loglevel', 'error', '-i', output, '-f', 'null', '-']);
    process.stdout.write('PASS ' + name + '\n');
  }
  process.stdout.write('PASS Rubber Band high-quality pitch + time-stretch (tempo 1.25x + pitch +3 semitones)\n');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
