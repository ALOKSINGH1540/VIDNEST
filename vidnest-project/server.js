const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const UPLOADS = path.join(ROOT, 'uploads');
const PROCESSED = path.join(ROOT, 'processed');
for (const dir of [UPLOADS, PROCESSED]) fs.mkdirSync(dir, {recursive:true});

app.use(express.json({limit:'2mb'}));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOADS));
app.use('/processed', express.static(PROCESSED));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
    cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext || '.mp4'}`);
  }
});
const upload = multer({
  storage,
  limits:{fileSize:1024*1024*1024},
  fileFilter: (_req, file, cb) => {
    const ok = /^(video\/(mp4|webm|quicktime|x-matroska|x-msvideo)|application\/octet-stream)$/.test(file.mimetype) ||
      /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.originalname);
    cb(ok ? null : new Error('Please upload a supported video file (MP4, MOV, WEBM, MKV or AVI).'), ok);
  }
});

function runCommand(command, args, friendlyName) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {windowsHide:true});
    let stderr = '';
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', e => reject(new Error(`${friendlyName} could not start. Check that it is installed. ${e.message}`)));
    child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr.slice(-2200) || `${friendlyName} failed (exit ${code}).`)));
  });
}
function runFfmpeg(args) {
  return runCommand(process.env.FFMPEG_PATH || 'ffmpeg', args, 'FFmpeg');
}
function safeInput(name) {
  if (typeof name !== 'string' || name.includes('..') || path.basename(name) !== name) throw new Error('Invalid video filename.');
  const p = path.join(UPLOADS, name);
  if (!fs.existsSync(p)) throw new Error('Uploaded video not found. Upload the video again.');
  return p;
}
function outputName(ext) { return `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`; }
function isPublicHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return false; }
  if (!['http:','https:'].includes(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || h === '::' ||
      /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
      /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
      /^fc/i.test(h) || /^fd/i.test(h) || /^fe80:/i.test(h)) return false;
  return true;
}
async function transcribeVideo(filename, format = 'txt') {
  const input = safeInput(filename);
  const args = [input, '--model', process.env.WHISPER_MODEL || 'base',
    '--output_format', format, '--output_dir', PROCESSED];
  await runCommand(process.env.WHISPER_COMMAND || 'whisper', args, 'Whisper');
  const transcriptPath = path.join(PROCESSED, `${path.basename(input, path.extname(input))}.${format}`);
  if (!fs.existsSync(transcriptPath)) throw new Error(`Whisper did not create a ${format} file.`);
  return transcriptPath;
}
const transcriptJobs = new Map();
function startTranscriptJob(filename) {
  if (transcriptJobs.has(filename)) return transcriptJobs.get(filename);
  const input = safeInput(filename);
  const transcriptPath = path.join(PROCESSED, `${path.basename(input, path.extname(input))}.txt`);
  if (fs.existsSync(transcriptPath)) {
    const ready = {status:'ready', transcript:fs.readFileSync(transcriptPath,'utf8').trim()};
    transcriptJobs.set(filename, ready); return ready;
  }
  const job = {status:'processing', transcript:''};
  transcriptJobs.set(filename, job);
  transcribeVideo(filename, 'txt').then(file => {
    job.status = 'ready'; job.transcript = fs.readFileSync(file,'utf8').trim();
  }).catch(error => { job.status='error'; job.message=error.message; });
  return job;
}

app.get('/api/health', (_req,res) => res.json({ok:true,ffmpegConfigured:true}));
app.post('/api/upload', upload.single('video'), (req,res) => {
  if (!req.file) return res.status(400).json({error:'Choose a video file first.'});
  let job;
  try { job = startTranscriptJob(req.file.filename); }
  catch (e) { return res.status(400).json({error:e.message}); }
  res.json({filename:req.file.filename,originalName:req.file.originalname,
    url:`/uploads/${encodeURIComponent(req.file.filename)}`,size:req.file.size,transcriptStatus:job.status});
});
app.get('/api/transcript-status/:filename', (req,res) => {
  try {
    const job = startTranscriptJob(String(req.params.filename));
    res.json({status:job.status,message:job.status==='ready'
      ? 'Video transcript is ready. Ask questions about its content.'
      : job.status==='processing' ? 'Preparing the transcript in the background…'
      : job.message || 'Transcript could not be prepared.'});
  } catch (e) { res.status(400).json({error:e.message}); }
});

// Preview is handled in the browser. This endpoint only runs after the user presses Download Video.

app.post(['/api/load-url', '/api/download-url'], async (req, res) => {
  try {
    const videoUrl = String(req.body.url || '').trim();

    if (!isPublicHttpUrl(videoUrl)) {
      return res.status(400).json({
        error: 'Please enter a valid public HTTP/HTTPS video URL.'
      });
    }

    const prefix = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const template = path.join(UPLOADS, `${prefix}.%(ext)s`);

    await runCommand(
      process.env.YTDLP_COMMAND || 'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--restrict-filenames',
        '--max-filesize', '1G',
        '--retries', '3',
        '--fragment-retries', '3',
        '--socket-timeout', '30',
        '-f', 'best[ext=mp4]/best',
        '-o', template,
        videoUrl
      ],
      'yt-dlp'
    );

    const files = fs.readdirSync(UPLOADS)
      .filter(f => f.startsWith(prefix + '.'));

    if (!files.length) {
      throw new Error('Download finished but video file was not created.');
    }

    const actual = files[0];

    const title = path.basename(actual)
      .replace(/^\d+-[a-f0-9]+-?/, '')
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ') || 'Linked video';

    const job = startTranscriptJob(actual);

    return res.json({
      filename: actual,
      originalName: title,
      url: `/uploads/${encodeURIComponent(actual)}`,
      transcriptStatus: job.status,
      transcriptMessage: 'Video downloaded. Transcript preparation started.'
    });

  } catch (error) {
    console.error('Video download error:', error);
    return res.status(400).json({
      error: error.message || 'Video download failed.'
    });
  }
});
