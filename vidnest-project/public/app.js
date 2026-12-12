
/* =========================================
   VIDNEST - COMPLETE APP.JS
========================================= */

const $ = (selector) => document.querySelector(selector);

const videoPlayer = $('#videoPlayer');
const embedPlayer = $('#embedPlayer');

let currentFilename = null;
let currentVideoUrl = null;
let currentVideoName = 'Current video';
let currentSourceUrl = null;
let processedUrl = null;
let activeTool = null;

let toastTimer = null;
let transcriptPollTimer = null;
let downloadInProgress = false;

/* =========================================
   TOAST NOTIFICATION
========================================= */

function toast(message) {
  const el = $('#toast');

  if (!el) return;

  el.textContent = message;
  el.classList.add('show');

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3600);
}

/* =========================================
   DOWNLOAD BUTTON
========================================= */

function setDownloadEnabled(enabled) {
  const btn = $('#downloadBtn');

  if (!btn) return;

  btn.disabled = !enabled;
  btn.classList.toggle('disabled', !enabled);
}

/* =========================================
   EMPTY VIDEO STATE
========================================= */

function showEmptyState() {
  if (videoPlayer) {
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.hidden = true;
  }

  if (embedPlayer) {
    embedPlayer.removeAttribute('src');
    embedPlayer.hidden = true;
  }

  if ($('.empty-state')) {
    $('.empty-state').hidden = false;
  }
}

/* =========================================
   API REQUEST FUNCTION
========================================= */

async function apiJson(url, options = {}) {
  const controller = new AbortController();

  const timeout = setTimeout(() => {
    controller.abort();
  }, 15 * 60 * 1000);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(
        data.error || `Request failed: ${response.status}`
      );
    }

    return data;

  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(
        'Request timed out. Please check the server logs.'
      );
    }

    throw error;

  } finally {
    clearTimeout(timeout);
  }
}

/* =========================================
   VIDEO PREVIEW
========================================= */

function setPreview(kind, previewUrl, name, originalUrl = null) {
  clearInterval(transcriptPollTimer);
  transcriptPollTimer = null;

  currentFilename = null;
  currentSourceUrl = originalUrl;
  currentVideoUrl = previewUrl;
  currentVideoName = name || 'Video preview';
  processedUrl = null;

  if (videoPlayer) {
    videoPlayer.pause();
    videoPlayer.removeAttribute('src');
    videoPlayer.hidden = true;
  }

  if ($('.empty-state')) {
    $('.empty-state').hidden = true;
  }

  if (kind === 'youtube' || kind === 'instagram') {
    embedPlayer.src = previewUrl;
    embedPlayer.hidden = false;

  } else {
    embedPlayer.removeAttribute('src');
    embedPlayer.hidden = true;

    videoPlayer.src = previewUrl;
    videoPlayer.hidden = false;
    videoPlayer.load();
  }

  $('#videoTitle').textContent = currentVideoName;

  $('#videoSub').textContent =
    kind === 'instagram'
      ? 'Instagram preview'
      : kind === 'youtube'
        ? 'YouTube preview'
        : 'Direct video preview';

  $('#downloadTitle').textContent = 'Preview Ready';

  $('#downloadText').textContent =
    'Press Download Video to save a supported video.';

  setDownloadEnabled(Boolean(originalUrl));

  toast('Video preview loaded.');
}

/* =========================================
   DOWNLOADED VIDEO
========================================= */

function setDownloadedVideo(result) {
  currentFilename = result.filename;
  currentVideoUrl = result.url;
  currentVideoName = result.originalName || 'Downloaded video';

  currentSourceUrl = null;
  processedUrl = null;

  embedPlayer.removeAttribute('src');
  embedPlayer.hidden = true;

  videoPlayer.src = result.url;
  videoPlayer.hidden = false;
  videoPlayer.load();

  $('.empty-state').hidden = true;

  $('#videoTitle').textContent = currentVideoName;

  $('#videoSub').textContent =
    result.transcriptMessage || 'Video ready for tools.';

  $('#downloadTitle').textContent = 'Video Ready!';

  $('#downloadText').textContent =
    'Your video is saved. You can now use video tools.';

  setDownloadEnabled(true);

  monitorTranscript(currentFilename);
}

/* =========================================
   PARSE VIDEO URL
========================================= */

function parseVideoLink(raw) {
  const u = new URL(raw);

  const host = u.hostname
    .toLowerCase()
    .replace(/^www\./, '');

  // YouTube short URL
  if (host === 'youtu.be') {
    const id = u.pathname.split('/').filter(Boolean)[0];

    if (id) {
      return {
        kind: 'youtube',
        embed:
          `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
        name: 'YouTube video'
      };
    }
  }

  // YouTube normal URL
  if (
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com'
  ) {
    let id = u.searchParams.get('v');

    if (!id && /^\/(shorts|embed|live)\//.test(u.pathname)) {
      id = u.pathname.split('/')[2];
    }

    if (id) {
      return {
        kind: 'youtube',
        embed:
          `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
        name: 'YouTube video'
      };
    }
  }

  // Instagram URL
  if (host === 'instagram.com' || host === 'instagr.am') {
    const match = u.pathname.match(
      /^\/(p|reel|reels|tv)\/([^/]+)/i
    );

    if (match) {
      return {
        kind: 'instagram',
        embed:
          `https://www.instagram.com/${match[1]}/${match[2]}/embed`,
        name: 'Instagram video'
      };
    }
  }

  // Direct video URL
  return {
    kind: 'direct',
    embed: raw,
    name: 'Video preview'
  };
}

/* =========================================
   VIDEO URL FORM
========================================= */

$('#linkForm').addEventListener('submit', (e) => {
  e.preventDefault();

  const raw = $('#videoUrl').value.trim();

  if (!raw) {
    return toast('Please enter a video link.');
  }

  try {
    const u = new URL(raw);

    if (!['http:', 'https:'].includes(u.protocol)) {
      throw new Error('Invalid URL');
    }

    const parsed = parseVideoLink(raw);

    setPreview(
      parsed.kind,
      parsed.embed,
      parsed.name,
      raw
    );

    if (parsed.kind === 'instagram') {
      toast('Instagram embedding depends on post settings.');
    }

  } catch (error) {
    toast('Enter a valid HTTP or HTTPS video URL.');
  }
});

/* =========================================
   DOWNLOAD VIDEO
========================================= */

$('#downloadBtn').addEventListener('click', async () => {

  if (downloadInProgress) return;

  // Download already saved video
  if (currentFilename) {
    const url = processedUrl || currentVideoUrl;

    if (!url) {
      return toast('No video available.');
    }

    const a = document.createElement('a');

    a.href = url;
    a.download = processedUrl
      ? 'vidnest-processed-video.mp4'
      : currentFilename;

    document.body.appendChild(a);
    a.click();
    a.remove();

    return;
  }

  // Original URL required
  if (!currentSourceUrl) {
    return toast('Please load a video URL first.');
  }

  const btn = $('#downloadBtn');

  downloadInProgress = true;

  btn.disabled = true;
  btn.textContent = 'Downloading...';

  $('#downloadText').textContent =
    'Connecting to video downloader. Please wait...';

  try {

    const result = await apiJson('/api/download-url', {
      method: 'POST',

      headers: {
        'Content-Type': 'application/json'
      },

      body: JSON.stringify({
        url: currentSourceUrl
      })
    });

    if (!result.filename || !result.url) {
      throw new Error(
        'Server did not return a valid video file.'
      );
    }

    setDownloadedVideo(result);

    toast('Video downloaded successfully!');

  } catch (error) {

    console.error('Download failed:', error);

    $('#downloadText').textContent = error.message;

    toast('Download failed: ' + error.message);

  } finally {

    downloadInProgress = false;

    btn.textContent = '⇩ Download Video';

    btn.disabled = !currentFilename && !currentSourceUrl;

    btn.classList.toggle('disabled', btn.disabled);
  }

});

/* =========================================
   UPLOAD VIDEO
========================================= */

$('#videoFile').addEventListener('change', async (e) => {

  const file = e.target.files[0];

  if (!file) return;

  const data = new FormData();

  data.append('video', file);

  $('#downloadText').textContent = 'Uploading video...';

  setDownloadEnabled(false);

  try {

    const result = await apiJson('/api/upload', {
      method: 'POST',
      body: data
    });

    if (!result.filename || !result.url) {
      throw new Error('Invalid upload response from server.');
    }

    setDownloadedVideo(result);

    toast('Video uploaded successfully.');

  } catch (error) {

    console.error('Upload failed:', error);

    toast(error.message);

    $('#downloadText').textContent =
      'Upload failed: ' + error.message;

    setDownloadEnabled(true);

  } finally {

    e.target.value = '';

  }

});

/* =========================================
   TRANSCRIPT STATUS
========================================= */

function monitorTranscript(filename) {

  if (!filename) return;

  clearInterval(transcriptPollTimer);

  let attempts = 0;
  let checking = false;

  const check = async () => {

    if (checking) return;

    checking = true;
    attempts++;

    try {

      const result = await apiJson(
        `/api/transcript-status/${encodeURIComponent(filename)}`
      );

      if (result.status === 'ready') {

        $('#videoSub').textContent = result.message;

        clearInterval(transcriptPollTimer);
        transcriptPollTimer = null;

        toast('Transcript ready. AI chat is available.');

      } else if (result.status === 'processing') {

        $('#videoSub').textContent =
          'Preparing transcript...';

      } else {

        $('#videoSub').textContent =
          result.message || 'Transcript unavailable.';

        clearInterval(transcriptPollTimer);
        transcriptPollTimer = null;

      }

    } catch (error) {

      $('#videoSub').textContent = error.message;

      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;

    } finally {

      checking = false;

    }
  };

  check();

  transcriptPollTimer = setInterval(() => {

    if (attempts >= 120) {

      $('#videoSub').textContent =
        'Transcript is taking longer than usual.';

      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;

    } else {

      check();

    }

  }, 3000);
}

/* =========================================
   VIDEO TOOLS CONFIGURATION
========================================= */

const toolConfig = {

  trim: {
    title: 'Trim Video',
    desc: 'Choose start time and duration.',

    fields: `
      <div class="field">
        <label for="trimStart">Start time (seconds)</label>
        <input
          id="trimStart"
          type="number"
          min="0"
          step="0.1"
          value="0"
        >
      </div>

      <div class="field">
        <label for="trimDuration">Duration (seconds)</label>
        <input
          id="trimDuration"
          type="number"
          min="0.1"
          value="10"
        >
      </div>
    `,

    endpoint: '/api/process/trim'
  },

  convert: {
    title: 'Convert Format',
    desc: 'Convert video format.',

    fields: `
      <div class="field">
        <label for="convertFormat">Output format</label>

        <select id="convertFormat">
          <option value="mp4">MP4</option>
          <option value="mov">MOV</option>
          <option value="webm">WEBM</option>
        </select>
      </div>
    `,

    endpoint: '/api/process/convert'
  },

  enhance: {
    title: 'Enhance Video',
    desc: 'Improve video quality.',

    fields: '<p>Create an enhanced copy of your video.</p>',

    endpoint: '/api/process/enhance'
  },

  captions: {
    title: 'Generate Captions',
    desc: 'Generate subtitles using Whisper.',

    fields: '<p>Requires Whisper installed on the server.</p>',

    endpoint: '/api/process/captions'
  }

};

/* =========================================
   OPEN VIDEO TOOL
========================================= */

function openTool(name) {

  if (!currentFilename) {
    return toast('Download or upload a video first.');
  }

  const config = toolConfig[name];

  if (!config) {
    return toast('Unknown video tool.');
  }

  activeTool = name;

  $('#modalTitle').textContent = config.title;

  $('#modalDescription').textContent = config.desc;

  $('#modalFields').innerHTML = config.fields;

  $('#toolStatus').textContent = '';

  $('#runTool').disabled = false;

  $('#runTool').textContent = 'Run Tool';

  $('#toolModal').hidden = false;
}

/* =========================================
   TOOL BUTTONS
========================================= */

document.querySelectorAll('[data-tool]').forEach(btn => {

  btn.addEventListener('click', () => {

    openTool(btn.dataset.tool);

  });

});

/* =========================================
   CLOSE TOOL MODAL
========================================= */

$('#closeModal').addEventListener('click', () => {

  $('#toolModal').hidden = true;

});

$('#toolModal').addEventListener('click', (e) => {

  if (e.target === $('#toolModal')) {

    $('#toolModal').hidden = true;

  }

});

/* =========================================
   RUN VIDEO TOOL
========================================= */

$('#runTool').addEventListener('click', async () => {

  if (!activeTool || !currentFilename) return;

  const config = toolConfig[activeTool];

  const body = {
    filename: currentFilename
  };

  if (activeTool === 'trim') {

    body.start = $('#trimStart').value;

    body.duration = $('#trimDuration').value;

    if (
      Number(body.start) < 0 ||
      Number(body.duration) <= 0
    ) {
      return toast('Enter valid trim values.');
    }

  }

  if (activeTool === 'convert') {

    body.format = $('#convertFormat').value;

  }

  const btn = $('#runTool');

  btn.disabled = true;

  btn.textContent = 'Processing...';

  $('#toolStatus').textContent = 'Please wait...';

  try {

    const result = await apiJson(config.endpoint, {

      method: 'POST',

      headers: {
        'Content-Type': 'application/json'
      },

      body: JSON.stringify(body)

    });

    if (activeTool === 'captions') {

      const a = document.createElement('a');

      a.href = result.url;

      a.download = result.filename;

      document.body.appendChild(a);

      a.click();

      a.remove();

      $('#toolStatus').textContent = result.message;

      toast('Captions generated.');

    } else {

      processedUrl = result.url;

      currentVideoUrl = result.url;

      videoPlayer.src = result.url;

      videoPlayer.hidden = false;

      videoPlayer.load();

      embedPlayer.hidden = true;

      embedPlayer.removeAttribute('src');

      $('#downloadTitle').textContent =
        'Processed Video Ready!';

      $('#downloadText').textContent = result.message;

      setDownloadEnabled(true);

      $('#toolStatus').textContent = result.message;

      toast(result.message);

    }

    setTimeout(() => {

      $('#toolModal').hidden = true;

    }, 900);

  } catch (error) {

    console.error('Tool error:', error);

    $('#toolStatus').textContent = error.message;

    toast(error.message);

  } finally {

    btn.disabled = false;

    btn.textContent = 'Run Tool';

  }

});

/* =========================================
   CHAT ASSISTANT
========================================= */

function addMessage(message, type) {

  const row = document.createElement('div');

  row.className =
    `message-row ${type === 'user' ? 'user-row' : ''}`;

  if (type !== 'user') {

    const avatar = document.createElement('div');

    avatar.className = 'bot-avatar';

    avatar.textContent = '▣';

    row.appendChild(avatar);

  }

  const bubble = document.createElement('div');

  bubble.className =
    `message ${type === 'user' ? 'user-message' : 'bot-message'}`;

  bubble.textContent = message;

  row.appendChild(bubble);

  $('#chatMessages').appendChild(row);

  $('#chatMessages').scrollTop =
    $('#chatMessages').scrollHeight;

  return bubble;
}

/* =========================================
   CHAT FORM
========================================= */

$('#chatForm').addEventListener('submit', async (e) => {

  e.preventDefault();

  const question = $('#chatQuestion').value.trim();

  if (!question) return;

  addMessage(question, 'user');

  $('#chatQuestion').value = '';

  const pending = addMessage('Thinking...', 'bot');

  try {

    const data = await apiJson('/api/chat', {

      method: 'POST',

      headers: {
        'Content-Type': 'application/json'
      },

      body: JSON.stringify({

        question,

        videoName: currentVideoName,

        filename: currentFilename

      })

    });

    pending.textContent = data.answer || 'No answer received.';

  } catch (error) {

    pending.textContent =
      `Sorry, something went wrong: ${error.message}`;

  }

});

/* =========================================
   EXPAND CHAT
========================================= */

$('#expandChat').addEventListener('click', () => {

  $('#chatPanel').classList.toggle('chat-expanded');

});

/* =========================================
   ATTACH VIDEO
========================================= */

$('#attachBtn').addEventListener('click', () => {

  $('#videoFile').click();

});

/* =========================================
   NAVIGATION
========================================= */

document.querySelectorAll('.nav-link').forEach(link => {

  link.addEventListener('click', () => {

    document.querySelectorAll('.nav-link').forEach(n => {

      n.classList.remove('active');

    });

    link.classList.add('active');

    const view = link.dataset.view;

    if (view === 'chat') {

      $('#chatQuestion').focus();

      $('#chatPanel').scrollIntoView({

        behavior: 'smooth',

        block: 'center'

      });

    } else if (view === 'tools') {

      if (currentFilename) {

        openTool('trim');

      } else {

        toast('Download or upload a video first.');

      }

    } else if (view === 'downloads') {

      $('#downloadBtn').click();

    } else if (view === 'settings') {

      toast(
        'Settings are configured through server environment variables.'
      );

    } else if (view === 'help') {

      toast(
        'Paste a link to preview it, then download if permitted.'
      );

    }

  });

});

/* =========================================
   NOTIFICATIONS
========================================= */

$('#notifications').addEventListener('click', () => {

  toast('You are all caught up!');

});

/* =========================================
   PROFILE
========================================= */

$('#profile').addEventListener('click', () => {

  toast('Profile settings are not configured yet.');

});

/* =========================================
   PRO BUTTON
========================================= */

$('#proBtn').addEventListener('click', () => {

  toast('VidNest Pro plans are not connected yet.');

});

/* =========================================
   APP INITIALIZATION
========================================= */

document.addEventListener('DOMContentLoaded', () => {

  if (!currentFilename) {
    setDownloadEnabled(false);
  }

  console.log('VidNest app initialized successfully.');

});
