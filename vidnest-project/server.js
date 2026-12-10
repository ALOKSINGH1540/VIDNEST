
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

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname)
      .toLowerCase()
      .replace(/[^.a-z0-9]/g, '');

    cb(
      null,
      `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext || '.mp4'}`
    );
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^(video\/(mp4|webm|quicktime|x-matroska|x-msvideo)|application\/octet-stream)$/.test(file.mimetype) ||
      /\.(mp4|mov|m4v|webm|mkv|avi)$/i.test(file.originalname);

    cb(
      ok ? null : new Error(
        'Please upload a supported video file (MP4, MOV, WEBM, MKV or AVI).'
      ),
      ok
    );
  }
});

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args);
    let err = '';

    child.stderr.on('data', d => {
      err += d.toString();
    });

    child.on('error', e => {
      reject(new Error(
        `FFmpeg could not start. Install FFmpeg and add it to PATH. ${e.message}`
      ));
    });

    child.on('close', code => {
      code === 0
        ? resolve()
        : reject(new Error(err.slice(-1800) || `FFmpeg exited with code ${code}`));
    });
  });
}

function safeInput(name) {
  if (
    typeof name !== 'string' ||
    name.includes('..') ||
    path.basename(name) !== name
  ) {
    throw new Error('Invalid video filename.');
  }

  const p = path.join(UPLOADS, name);

  if (!fs.existsSync(p)) {
    throw new Error('Uploaded video not found. Upload the video again.');
  }

  return p;
}

function outputName(ext) {
  return `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
}

function isPublicHttpUrl(raw) {
  let u;

  try {
    u = new URL(raw);
  } catch {
    return false;
  }

  if (
    !['http:', 'https:'].includes(u.protocol) ||
    u.username ||
    u.password
  ) {
    return false;
  }

  const h = u.hostname.toLowerCase();

  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h === '::1' ||
    /^127\./.test(h) ||
    /^10\./.test(h) ||
    /^192\.168\./.test(h) ||
    /^169\.254\./.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h)
  ) {
    return false;
  }

  return true;
}

function runCommand(command, args, friendlyName) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stderr = '';

    child.stderr.on('data', d => {
      stderr += d.toString();
    });

    child.on('error', e => {
      reject(new Error(
        `${friendlyName} is not installed or not in PATH. ${e.message}`
      ));
    });

    child.on('close', code => {
      code === 0
        ? resolve()
        : reject(new Error(
            stderr.slice(-2200) || `${friendlyName} failed (exit ${code}).`
          ));
    });
  });
}

async function transcribeVideo(filename) {
  const input = safeInput(filename);
  const command = process.env.WHISPER_COMMAND || 'whisper';

  await runCommand(
    command,
    [
      input,
      '--model',
      process.env.WHISPER_MODEL || 'base',
      '--output_format',
      'txt',
      '--output_dir',
      PROCESSED
    ],
    'Whisper'
  );

  const transcriptPath = path.join(
    PROCESSED,
    `${path.basename(input, path.extname(input))}.txt`
  );

  if (!fs.existsSync(transcriptPath)) {
    throw new Error('Whisper did not create a transcript.');
  }

  const transcript = fs.readFileSync(transcriptPath, 'utf8').trim();

  if (!transcript) {
    throw new Error('No speech was detected in this video.');
  }

  return transcript;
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
    const readyJob = {
      status: 'ready',
      transcript: fs.readFileSync(transcriptPath, 'utf8').trim()
    };

    transcriptJobs.set(filename, readyJob);
    return readyJob;
  }

  const job = {
    status: 'processing',
    transcript: ''
  };

  transcriptJobs.set(filename, job);

  transcribeVideo(filename)
    .then(transcript => {
      job.status = 'ready';
      job.transcript = transcript;
    })
    .catch(error => {
      job.status = 'error';
      job.message = error.message;
    });

  return job;
}

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    ffmpegConfigured: true
  });
});

// Video upload
app.post('/api/upload', upload.single('video'), (req, res) => {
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
});

// Transcript status
app.get('/api/transcript-status/:filename', (req, res) => {
  try {
    const filename = String(req.params.filename);
    const job = startTranscriptJob(filename);

    res.json({
      status: job.status,
      message:
        job.status === 'ready'
          ? 'Video transcript is ready. Ask questions about its content.'
          : job.status === 'processing'
            ? 'Preparing the transcript in the background…'
            : job.message || 'Transcript could not be prepared.'
    });
  } catch (error) {
    res.status(400).json({
      error: error.message
    });
  }
});

// Load video URL
app.post('/api/load-url', async (req, res) => {
  try {
    const videoUrl = String(req.body.url || '').trim();

    if (!isPublicHttpUrl(videoUrl)) {
      return res.status(400).json({
        error: 'Enter a valid public HTTP/HTTPS video URL. Local/private network addresses are not allowed.'
      });
    }

    const filename =
      `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.%(ext)s`;

    const template = path.join(UPLOADS, filename);

    await runCommand(
      process.env.YTDLP_COMMAND || 'yt-dlp',
      [
        '--no-playlist',
        '--no-warnings',
        '--restrict-filenames',
        '--max-filesize',
        '1G',
        '-f',
        'bv*+ba/b',
        '--merge-output-format',
        'mp4',
        '-o',
        template,
        videoUrl
      ],
      'yt-dlp'
    );

    const files = fs.readdirSync(UPLOADS).filter(f =>
      f.startsWith(filename.split('.%')[0])
    );

    if (!files.length) {
      throw new Error(
        'The video downloader finished but no video file was found.'
      );
    }

    const actual = files
      .map(f => ({
        f,
        t: fs.statSync(path.join(UPLOADS, f)).mtimeMs
      }))
      .sort((a, b) => b.t - a.t)[0].f;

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
      transcriptMessage:
        job.status === 'processing'
          ? 'Video loaded. Preparing the transcript in the background…'
          : 'Video loaded. The transcript is ready.'
    });
  } catch (e) {
    res.status(400).json({
      error: e.message
    });
  }
});

// Trim video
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
    const out = path.join(PROCESSED, name);

    await runFfmpeg([
      '-y',
      '-ss',
      String(start),
      '-i',
      input,
      '-t',
      String(duration),
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      '-movflags',
      '+faststart',
      out
    ]);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: 'Your trimmed video is ready.'
    });
  } catch (e) {
    res.status(400).json({
      error: e.message
    });
  }
});

// Convert video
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
    const out = path.join(PROCESSED, name);
    const args = ['-y', '-i', input];

    if (format === 'webm') {
      args.push('-c:v', 'libvpx-vp9', '-c:a', 'libopus');
    } else if (format === 'mov') {
      args.push('-c:v', 'libx264', '-c:a', 'aac');
    } else {
      args.push(
        '-c:v',
        'libx264',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart'
      );
    }

    args.push(out);

    await runFfmpeg(args);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: `Converted to ${format.toUpperCase()}.`
    });
  } catch (e) {
    res.status(400).json({
      error: e.message
    });
  }
});

// Enhance video
app.post('/api/process/enhance', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);
    const name = outputName('mp4');
    const out = path.join(PROCESSED, name);

    await runFfmpeg([
      '-y',
      '-i',
      input,
      '-vf',
      'hqdn3d=1.5:1.5:6:6,eq=contrast=1.08:saturation=1.08:brightness=0.02,unsharp=5:5:0.7:3:3:0.3',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '20',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      out
    ]);

    res.json({
      url: `/processed/${name}`,
      filename: name,
      message: 'Video enhancement completed.'
    });
  } catch (e) {
    res.status(400).json({
      error: e.message
    });
  }
});

// Generate captions
app.post('/api/process/captions', async (req, res) => {
  try {
    const input = safeInput(req.body.filename);

    const command = process.env.WHISPER_COMMAND || 'whisper';

    const args = [
      input,
      '--model',
      process.env.WHISPER_MODEL || 'base',
      '--output_format',
      'srt',
      '--output_dir',
      PROCESSED
    ];

    await new Promise((resolve, reject) => {
      const p = spawn(command, args);
      let err = '';

      p.stderr.on('data', d => {
        err += d.toString();
      });

      p.on('error', e => {
        reject(new Error(
          `Captions need OpenAI Whisper installed. ${e.message}`
        ));
      });

      p.on('close', code => {
        code === 0
          ? resolve()
          : reject(new Error(
              err.slice(-1200) || 'Whisper caption generation failed.'
            ));
      });
    });

    const srt = path.join(
      PROCESSED,
      `${path.basename(input, path.extname(input))}.srt`
    );

    if (!fs.existsSync(srt)) {
      throw new Error(
        'Whisper finished but the subtitle file was not found.'
      );
    }

    const finalName = `${Date.now()}-captions.srt`;

    fs.copyFileSync(srt, path.join(PROCESSED, finalName));

    res.json({
      url: `/processed/${finalName}`,
      filename: finalName,
      message: 'Captions generated successfully.'
    });
  } catch (e) {
    res.status(400).json({
      error: e.message
    });
  }
});

// Gemini AI Chat with retry and fallback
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
      error: 'Gemini API key is missing. Add GEMINI_API_KEY in Render Environment Variables.'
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
    } catch (_) {}
  }

  const system = transcript
    ? `You are VidNest, a video-understanding assistant.
Answer using the supplied transcript of the current video.
Video title: ${videoName}.
Be accurate and answer in the user's language.
If information is missing, say so. Never invent scenes or facts.

VIDEO TRANSCRIPT:
${transcript}`
    : `You are VidNest's helpful AI assistant.
Current video: ${videoName}.
No transcript is available.
Do not pretend you watched the video.
Explain that content-aware answers require a transcript.`;

  const primaryModel =
    process.env.GEMINI_MODEL || 'gemini-3.8-flash';

  const fallbackModel =
    process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';

  const models = [...new Set([
    primaryModel,
    fallbackModel
  ])];

  const wait = ms =>
    new Promise(resolve => setTimeout(resolve, ms));

  async function askGemini(model) {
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
      }),
      signal: AbortSignal.timeout(60000)
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      const error = new Error(
        data.error?.message ||
        `Gemini API returned HTTP ${response.status}`
      );

      error.status = response.status;
      error.retryable = [
        429,
        500,
        502,
        503,
        504
      ].includes(response.status);

      throw error;
    }

    const answer = (
      data.candidates?.[0]?.content?.parts || []
    )
      .map(part => part.text || '')
      .join('\n')
      .trim();

    if (!answer) {
      throw new Error(
        'Gemini returned an empty response. Please try again.'
      );
    }

    return answer;
  }

  let lastError;

  for (const model of models) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        console.log(
          `Gemini request: model=${model}, attempt=${attempt + 1}`
        );

        const answer = await askGemini(model);

        return res.json({
          answer,
          videoAware: Boolean(transcript),
          modelUsed: model
        });

      } catch (error) {
        lastError = error;

        console.error(
          `Gemini error (${model}):`,
          error.message
        );

        if (error.retryable === false) {
          return res.status(error.status || 500).json({
            error: `AI chat failed: ${error.message}`
          });
        }

        if (attempt < 2) {
          const delay = 1000 * Math.pow(2, attempt);
          await wait(delay);
        }
      }
    }
  }

  return res.status(503).json({
    error:
      `AI is temporarily busy. Both Gemini models were unavailable. ` +
      `Please try again shortly. Details: ${lastError?.message || 'Unknown error'}`
  });
});

// General error handler
app.use((err, _req, res, _next) => {
  res.status(400).json({
    error: err.message || 'Something went wrong.'
  });
});

app.listen(PORT, () => {
  console.log(`VidNest is running at http://localhost:${PORT}`);
});
