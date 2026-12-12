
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

for (const dir of [UPLOADS, PROCESSED]) {
  fs.mkdirSync(dir, { recursive: true });
}

app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOADS));
app.use('/processed', express.static(PROCESSED));

// ---------------- FILE UPLOAD ----------------

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname)
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, '');

    cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext || '.mp4'}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^(video\/(mp4|webm|quicktime|x-matroska|x-msvideo)|application\/octet-stream)$/.test(file.mimetype) ||
      /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.originalname);

    cb(ok ? null : new Error('Unsupported video file.'), ok);
  }
});

// ---------------- HELPERS ----------------

function runCommand(command, args, friendlyName) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stderr = '';

    child.stderr.on('data', data => {
      stderr += data.toString();
    });

    child.on('error', error => {
      reject(new Error(
        `${friendlyName} could not start. Check installation. ${error.message}`
      ));
    });

    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(
        stderr.slice(-2500) || `${friendlyName} failed with exit code ${code}.`
      ));
    });
  });
}

function runFfmpeg(args) {
  return runCommand(
    process.env.FFMPEG_PATH || 'ffmpeg',
    args,
    'FFmpeg'
  );
}

function safeInput(name) {
  if (
    typeof name !== 'string' ||
    name.includes('..') ||
    path.basename(name) !== name
  ) {
    throw new Error('Invalid video filename.');
  }

  const file = path.join(UPLOADS, name);

  if (!fs.existsSync(file)) {
    throw new Error('Video file not found. Upload the video again.');
  }

  return file;
}

function outputName(ext) {
  return `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
}

function isPublicHttpUrl(raw) {
  let url;

  try {
    url = new URL(raw);
  } catch {
    return false;
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password
  ) {
    return false;
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '::' ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^fc/i.test(host) ||
    /^fd/i.test(host) ||
    /^fe80:/i.test(host)
  ) {
    return false;
  }

  return true;
}

// ---------------- TRANSCRIPTION ----------------

async function transcribeVideo(filename, format = 'txt') {
  const input = safeInput(filename);

  const args = [
    input,
    '--model', process.env.WHISPER_MODEL || 'base',
    '--output_format', format,
    '--output_dir', PROCESSED
  ];

  await runCommand(
    process.env.WHISPER_COMMAND || 'whisper',
    args,
    'Whisper'
  );

  const transcriptPath = path.join(
    PROCESSED,
    `${path.basename(input, path.extname(input))}.${format}`
  );

  if (!fs.existsSync(transcriptPath)) {
    throw new Error(`Whisper did not create a ${format} file.`);
  }

  return transcriptPath;
}

const transcriptJobs = new Map();

function startTranscriptJob(filename) {
  if (transcriptJobs.has(filename)) {
    return transcriptJobs.get(filename);
  }

  const input = safeInput(filename);

  const transcriptPath = path.join(
    PROCESSED,
    `${path.basename(input, path.extname(input))}.txt`
  );

  if (fs.existsSync(transcriptPath)) {
    const ready = {
      status: 'ready',
      transcript: fs.readFileSync(transcriptPath, 'utf8').trim()
    };

    transcriptJobs.set(filename, ready);
    return ready;
  }

  const job = {
    status: 'processing',
    transcript: ''
  };

  transcriptJobs.set(filename, job);

  transcribeVideo(filename, 'txt')
    .then(file => {
      job.status = 'ready';
      job.transcript = fs.readFileSync(file, 'utf8').trim();
    })
    .catch(error => {
      job.status = 'error';
      job.message = error.message;
      console.error('Transcript error:', error);
    });

  return job;
}

// ---------------- HEALTH ----------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    ffmpegConfigured: true,
    chatConfigured: Boolean(process.env.GEMINI_API_KEY)
  });
});

// ---------------- UPLOAD API ----------------

app.post('/api/upload', upload.single('video'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        error: 'Choose a video file first.'
      });
    }

    const job = startTranscriptJob(req.file.filename);

    res.json({
      filename: req.file.filename,
      originalName: req.file.originalname,
      url: `/uploads/${encodeURIComponent(req.file.filename)}`,
      size: req.file.size,
      transcriptStatus: job.status
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- TRANSCRIPT STATUS ----------------

app.get('/api/transcript-status/:filename', (req, res) => {
  try {
    const job = startTranscriptJob(String(req.params.filename));

    res.json({
      status: job.status,
      message:
        job.status === 'ready'
          ? 'Video transcript is ready. Ask questions about its content.'
          : job.status === 'processing'
            ? 'Preparing transcript in the background...'
            : job.message || 'Transcript could not be prepared.'
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- YOUTUBE / URL DOWNLOAD ----------------

app.post(['/api/load-url', '/api/download-url'], async (req, res) => {
  try {
    const videoUrl = String(req.body.url || '').trim();

    if (!isPublicHttpUrl(videoUrl)) {
      return res.status(400).json({
        error: 'Enter a valid public HTTP/HTTPS video URL.'
      });
    }

    const prefix =
      `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;

    const template = path.join(
      UPLOADS,
      `${prefix}.%(ext)s`
    );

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

        // Select available video/audio formats with fallback.
        '-f', 'bv*+ba/b',

        // Merge separate streams into MP4 when possible.
        '--merge-output-format', 'mp4',

        '-o', template,
        videoUrl
      ],
      'yt-dlp'
    );

    const files = fs.readdirSync(UPLOADS)
      .filter(file => file.startsWith(prefix + '.'));

    if (!files.length) {
      throw new Error('Download finished but video file was not created.');
    }

    const actual = files
      .map(file => ({
        file,
        time: fs.statSync(path.join(UPLOADS, file)).mtimeMs
      }))
      .sort((a, b) => b.time - a.time)[0].file;

    const title = path.basename(actual)
      .replace(/^\d+-[a-f0-9]+-?/, '')
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ') || 'Linked video';

    const job = startTranscriptJob(actual);

    res.json({
      filename: actual,
      originalName: title,
      url: `/uploads/${encodeURIComponent(actual)}`,
      transcriptStatus: job.status,
      transcriptMessage: 'Video downloaded. Transcript preparation started.'
    });

  } catch (error) {
    console.error('Video download error:', error);

    res.status(400).json({
      error: error.message || 'Video download failed.'
    });
  }
});

// ---------------- TRIM VIDEO ----------------

app.post('/api/process/trim', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);
    const start = Number(req.body.start || 0);
    const duration = Number(req.body.duration);

    if (
      !Number.isFinite(start) ||
      start < 0 ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      duration > 86400
    ) {
      return res.status(400).json({
        error: 'Enter a valid start time and duration.'
      });
    }

    const name = outputName('mp4');
    const output = path.join(PROCESSED, name);

    await runFfmpeg([
      '-y',
      '-ss', String(start),
      '-i', input,
      '-t', String(duration),
      '-c:v', 'libx264',
      '-c:a', 'aac',
      '-movflags', '+faststart',
      output
    ]);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: 'Video trimmed successfully.'
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- CONVERT VIDEO ----------------

app.post('/api/process/convert', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);
    const format = String(req.body.format || 'mp4').toLowerCase();

    if (!['mp4', 'webm', 'mov'].includes(format)) {
      return res.status(400).json({
        error: 'Choose MP4, WEBM or MOV.'
      });
    }

    const name = outputName(format);
    const output = path.join(PROCESSED, name);
    const args = ['-y', '-i', input];

    if (format === 'webm') {
      args.push('-c:v', 'libvpx-vp9', '-c:a', 'libopus');
    } else {
      args.push('-c:v', 'libx264', '-c:a', 'aac');
      if (format === 'mp4') {
        args.push('-movflags', '+faststart');
      }
    }

    args.push(output);
    await runFfmpeg(args);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: `Converted to ${format.toUpperCase()}.`
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- ENHANCE VIDEO ----------------

app.post('/api/process/enhance', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);
    const name = outputName('mp4');
    const output = path.join(PROCESSED, name);

    await runFfmpeg([
      '-y',
      '-i', input,
      '-vf',
      'hqdn3d=1.5:1.5:6:6,eq=contrast=1.08:saturation=1.08:brightness=0.02,unsharp=5:5:0.7:3:3:0.3',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '20',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      output
    ]);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: 'Video enhancement completed.'
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- GENERATE CAPTIONS ----------------

app.post('/api/process/captions', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);

    const srtPath = await transcribeVideo(
      req.body.filename,
      'srt'
    );

    const finalName = outputName('srt');
    fs.copyFileSync(
      srtPath,
      path.join(PROCESSED, finalName)
    );

    res.json({
      url: `/processed/${finalName}`,
      filename: finalName,
      message: 'Captions generated successfully.'
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ---------------- GEMINI AI CHAT ----------------

app.post('/api/chat', async (req, res) => {
  const question = String(req.body.question || '').trim();

  if (!question) {
    return res.status(400).json({
      error: 'Type a question first.'
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(503).json({
      error: 'Gemini API key is missing. Add GEMINI_API_KEY in Environment Variables.'
    });
  }

  const videoName = String(
    req.body.videoName || 'the current video'
  ).slice(0, 200);

  const filename = req.body.filename
    ? String(req.body.filename)
    : '';

  let transcript = '';

  if (filename) {
    try {
      const input = safeInput(filename);

      const transcriptPath = path.join(
        PROCESSED,
        `${path.basename(input, path.extname(input))}.txt`
      );

      if (fs.existsSync(transcriptPath)) {
        transcript = fs.readFileSync(
          transcriptPath,
          'utf8'
        ).slice(0, 90000);
      }
    } catch (error) {
      console.error('Chat transcript lookup:', error.message);
    }
  }

  try {
    const system = transcript
      ? `You are VidNest, a helpful video assistant.
Answer questions using the supplied video transcript.
Video title: ${videoName}.
Answer in the user's language.
Do not invent details that are not in the transcript.

VIDEO TRANSCRIPT:
${transcript}`
      : `You are VidNest, a helpful assistant.
The current video is ${videoName}.
No transcript is available.
Do not pretend you watched the video.
Explain that video-specific answers require a transcript.`;

    const model =
      process.env.GEMINI_MODEL || 'gemini-2.5-flash';

    const apiUrl =
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: system }]
        },
        contents: [{
          role: 'user',
          parts: [{ text: question }]
        }],
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 2048
        }
      })
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error?.message ||
        `Gemini API returned HTTP ${response.status}`
      );
    }

    const answer = (
      data.candidates?.[0]?.content?.parts || []
    )
      .map(part => part.text || '')
      .join('\n')
      .trim();

    if (!answer) {
      throw new Error(
        'Gemini returned an empty response. Try again.'
      );
    }

    res.json({
      answer,
      videoAware: Boolean(transcript)
    });

  } catch (error) {
    console.error('Chat API error:', error);

    res.status(503).json({
      error: `AI chat request failed: ${error.message}`
    });
  }
});

// ---------------- ERROR HANDLER ----------------

app.use((error, _req, res, _next) => {
  console.error('Server error:', error);

  res.status(400).json({
    error: error.message || 'Something went wrong.'
  });
});

// ---------------- START SERVER ----------------

app.listen(PORT, '0.0.0.0', () => {
  console.log(`VidNest server running at http://localhost:${PORT}`);
});
