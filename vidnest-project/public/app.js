const $ = (s) => document.querySelector(s);
const videoPlayer = $('#videoPlayer');
let currentFilename = null;
let currentVideoUrl = null;
let currentVideoName = 'Current video';
let processedUrl = null;
let activeTool = null;
let toastTimer;
let transcriptPollTimer = null;

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}
function setVideo(url, name, filename = null) {
  currentVideoUrl = url; currentVideoName = name || 'Video'; currentFilename = filename; processedUrl = null;
  clearInterval(transcriptPollTimer);
  transcriptPollTimer = null;
  videoPlayer.src = url; videoPlayer.hidden = false; $('.empty-state').hidden = true;
  $('#videoTitle').textContent = currentVideoName; $('#videoSub').textContent = filename ? 'Uploaded video · Ready for video tools' : 'External video link · Preview';
  $('#downloadTitle').textContent = 'Video Ready!'; $('#downloadText').textContent = 'Your video is loaded. You can download or process it.';
  const btn = $('#downloadBtn'); btn.href = url; btn.download = filename || ''; btn.classList.remove('disabled'); btn.setAttribute('aria-disabled','false');
  toast('Video loaded successfully.');
}
function monitorTranscript(filename) {
  if (!filename) return;
  clearInterval(transcriptPollTimer);
  let attempts = 0;
  const check = async () => {
    attempts += 1;
    try {
      const response = await fetch(`/api/transcript-status/${encodeURIComponent(filename)}`);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not check transcript status.');
      if (result.status === 'ready') {
        $('#videoSub').textContent = result.message;
        clearInterval(transcriptPollTimer);
        transcriptPollTimer = null;
        toast('Transcript ready. AI chat can now answer about this video.');
      } else if (result.status === 'processing') {
        $('#videoSub').textContent = 'Preparing transcript in the background…';
      } else {
        $('#videoSub').textContent = result.message;
        clearInterval(transcriptPollTimer);
        transcriptPollTimer = null;
      }
    } catch (err) {
      $('#videoSub').textContent = err.message;
      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;
    }
  };
  check();
  transcriptPollTimer = setInterval(() => {
    if (attempts >= 120) {
      $('#videoSub').textContent = 'Transcript preparation is taking longer than usual. It may continue in the background.';
      clearInterval(transcriptPollTimer);
      transcriptPollTimer = null;
      return;
    }
    check();
  }, 3000);
}
$('#linkForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const raw = $('#videoUrl').value.trim();
  if (!raw) return toast('Please enter a video link.');
  try { const u = new URL(raw); if (!['http:', 'https:'].includes(u.protocol)) throw new Error(); }
  catch { toast('Enter a valid http or https video URL.'); return; }
  const loadButton = $('#linkForm button[type=submit]');
  if (loadButton) { loadButton.disabled = true; loadButton.textContent = 'Loading…'; }
  $('#videoSub').textContent = 'Downloading video and preparing its transcript…';
  try {
    const response = await fetch('/api/load-url', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ url:raw }) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not load this video link.');
    setVideo(result.url, result.originalName, result.filename);
    $('#videoSub').textContent = result.transcriptMessage;
    monitorTranscript(result.filename);
    toast('Video loaded successfully.');
  } catch (err) { toast(err.message); $('#videoSub').textContent = 'Could not load this link. Try a supported public video URL.'; }
  finally { if (loadButton) { loadButton.disabled = false; loadButton.textContent = 'Load Video'; } }
});
$('#videoFile').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const data = new FormData(); data.append('video', file);
  $('#downloadText').textContent = 'Uploading video…';
  try {
    const response = await fetch('/api/upload', { method:'POST', body:data }); const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Upload failed.');
    setVideo(result.url, result.originalName, result.filename);
    $('#videoSub').textContent = result.transcriptStatus === 'processing'
      ? 'Uploaded video ready. Preparing transcript in the background…'
      : 'Uploaded video ready.';
    monitorTranscript(result.filename);
    toast('Upload complete.');
  } catch (err) { toast(err.message); $('#downloadText').textContent = 'Upload failed. Try again.'; }
  e.target.value = '';
});
$('#downloadBtn').addEventListener('click', (e) => {
  if (!currentVideoUrl) { e.preventDefault(); toast('Load or upload a video first.'); return; }
  if (!currentFilename && !processedUrl) toast('For external links, download availability depends on the video host.');
});

const toolConfig = {
  trim: { title:'Trim Video', desc:'Choose the start point and how long the trimmed clip should be.', fields:`<div class="field"><label for="trimStart">Start time (seconds)</label><input id="trimStart" type="number" min="0" step="0.1" value="0"></div><div class="field"><label for="trimDuration">Duration (seconds)</label><input id="trimDuration" type="number" min="0.1" step="0.1" value="10"></div>`, endpoint:'/api/process/trim' },
  convert: { title:'Convert Format', desc:'Convert your uploaded video into a different format.', fields:`<div class="field"><label for="convertFormat">Output format</label><select id="convertFormat"><option value="mp4">MP4</option><option value="mov">MOV</option><option value="webm">WEBM</option></select></div>`, endpoint:'/api/process/convert' },
  enhance: { title:'Enhance Video', desc:'Apply noise reduction, colour correction and sharpening. Processing may take a while.', fields:`<p>VidNest will create an enhanced MP4 copy and keep your original file unchanged.</p>`, endpoint:'/api/process/enhance' },
  captions: { title:'Generate Captions', desc:'Create an SRT subtitle file using the optional local Whisper speech-recognition package.', fields:`<p>Requires Python Whisper and its model to be installed on your computer. Captions are generated from the audio track.</p>`, endpoint:'/api/process/captions' }
};
function openTool(name) {
  if (!currentFilename) { toast('Upload a video first to use video tools.'); return; }
  activeTool = name; const config = toolConfig[name];
  $('#modalTitle').textContent = config.title; $('#modalDescription').textContent = config.desc; $('#modalFields').innerHTML = config.fields; $('#toolStatus').textContent = '';
  $('#runTool').disabled = false; $('#runTool').textContent = 'Run Tool'; $('#toolModal').hidden = false;
}
document.querySelectorAll('[data-tool]').forEach(btn => btn.addEventListener('click', () => openTool(btn.dataset.tool)));
$('#closeModal').addEventListener('click', () => $('#toolModal').hidden = true);
$('#toolModal').addEventListener('click', e => { if (e.target === $('#toolModal')) $('#toolModal').hidden = true; });
$('#runTool').addEventListener('click', async () => {
  if (!activeTool || !currentFilename) return;
  const config = toolConfig[activeTool], body = { filename: currentFilename };
  if (activeTool === 'trim') { body.start = $('#trimStart').value; body.duration = $('#trimDuration').value; }
  if (activeTool === 'convert') body.format = $('#convertFormat').value;
  const btn = $('#runTool'); btn.disabled = true; btn.textContent = 'Processing…'; $('#toolStatus').textContent = 'Please wait…';
  try {
    const response = await fetch(config.endpoint, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Processing failed.');
    if (activeTool === 'captions') {
      const a = document.createElement('a'); a.href = result.url; a.download = result.filename; a.click();
      $('#toolStatus').textContent = result.message; toast('Caption file generated and downloaded.');
    } else {
      processedUrl = result.url; videoPlayer.src = result.url; videoPlayer.load();
      const link = $('#downloadBtn'); link.href = result.url; link.download = result.filename; link.classList.remove('disabled');
      $('#downloadTitle').textContent = 'Processed Video Ready!'; $('#downloadText').textContent = result.message;
      $('#toolStatus').textContent = result.message; toast(result.message);
    }
    setTimeout(() => { $('#toolModal').hidden = true; }, 900);
  } catch (err) { $('#toolStatus').textContent = err.message; toast(err.message); }
  finally { btn.disabled = false; btn.textContent = 'Run Tool'; }
});

function addMessage(text, type) {
  const row = document.createElement('div'); row.className = `message-row ${type === 'user' ? 'user-row' : ''}`;
  if (type !== 'user') { const avatar = document.createElement('div'); avatar.className = 'bot-avatar'; avatar.textContent = '▣'; row.appendChild(avatar); }
  const bubble = document.createElement('div'); bubble.className = `message ${type === 'user' ? 'user-message' : 'bot-message'}`; bubble.textContent = text; row.appendChild(bubble);
  $('#chatMessages').appendChild(row); $('#chatMessages').scrollTop = $('#chatMessages').scrollHeight; return bubble;
}
$('#chatForm').addEventListener('submit', async (e) => {
  e.preventDefault(); const question = $('#chatQuestion').value.trim(); if (!question) return;
  addMessage(question, 'user'); $('#chatQuestion').value = '';
  const pending = addMessage('Thinking…', 'bot');
  try {
    const response = await fetch('/api/chat', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ question, videoName:currentVideoName, filename:currentFilename }) });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Chat request failed.'); pending.textContent = data.answer;
  } catch (err) { pending.textContent = `Sorry, something went wrong: ${err.message}`; }
  $('#chatMessages').scrollTop = $('#chatMessages').scrollHeight;
});
$('#expandChat').addEventListener('click', () => $('#chatPanel').classList.toggle('chat-expanded'));
$('#attachBtn').addEventListener('click', () => $('#videoFile').click());
document.querySelectorAll('.nav-link').forEach(link => link.addEventListener('click', () => {
  document.querySelectorAll('.nav-link').forEach(n => n.classList.remove('active')); link.classList.add('active');
  const view = link.dataset.view;
  if (view === 'chat') { $('#chatQuestion').focus(); $('#chatPanel').scrollIntoView({behavior:'smooth',block:'center'}); }
  else if (view === 'tools') { if (currentFilename) openTool('trim'); else toast('Upload a video first to use video tools.'); }
  else if (view === 'downloads') $('#downloadBtn').click();
  else if (view === 'settings') toast('Settings: Ollama URL and model can be changed in the server environment variables.');
  else if (view === 'help') toast('Help: upload a video, then use the tools or ask the AI assistant.');
}));
$('#notifications').addEventListener('click', () => toast('You are all caught up!'));
$('#profile').addEventListener('click', () => toast('Profile settings are not configured in this demo.'));
$('#proBtn').addEventListener('click', () => toast('VidNest Pro plans are not connected yet.'));
