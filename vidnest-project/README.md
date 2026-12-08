# VidNest — Video Assistant

A responsive video-assistant dashboard inspired by the supplied reference image. The frontend is built with **HTML, CSS and browser JavaScript**. The backend is **Node.js + Express**. Video processing uses **FFmpeg** and the chat assistant can connect to a local **Ollama** model.

## Features

- Responsive dashboard with sidebar, video preview, AI chat and quick-feature cards.
- Paste a supported public video-page URL (such as many YouTube/Vimeo links) or a direct video URL; VidNest downloads it locally with yt-dlp, then prepares a transcript for AI Q&A.
- Upload and preview MP4, MOV, M4V, WEBM, MKV and AVI files (actual playback depends on browser codec support).
- Trim uploaded videos by start time and duration.
- Convert uploaded videos to MP4, MOV or WEBM.
- Enhance uploaded videos with denoising, colour adjustment and sharpening filters.
- Generate an SRT subtitle file using local Whisper (optional dependency).
- Download the original uploaded video or processed output.
- Video-aware AI chat: questions are answered using the downloaded video's speech transcript, not just the filename. If a detail is not in the transcript, the assistant must say so.

> Important: “Any video link” cannot be guaranteed. yt-dlp supports many public sites, but private, login/paywall, DRM-protected, age-restricted, region-blocked, or unsupported links may fail. The assistant analyses spoken audio via transcript; it does not independently see visual-only events, on-screen text, or silent scenes. Respect copyright and each platform’s terms.

## Requirements

- Node.js 18 or newer
- FFmpeg installed and available in PATH (required for trim/convert/enhance)
- Optional: Ollama installed and running for AI chat
- yt-dlp installed and available in PATH (required for loading supported video-page links)
- Python + OpenAI Whisper installed and available in PATH (required for transcript-based AI Q&A and captions)
- Ollama installed and running with a model pulled (required for AI answers)

## Run on Windows

1. Extract `VidNest-Project.zip`.
2. Open the extracted `vidnest-project` folder in VS Code.
3. Open Terminal in that folder.
4. Install packages:

   ```bash
   npm install
   ```

5. Install FFmpeg and add its `bin` folder to your Windows PATH. Close and reopen the terminal after changing PATH.
6. Install yt-dlp and Whisper in a Python environment (PowerShell):

   ```powershell
   py -m pip install -U yt-dlp openai-whisper
   ```

   Make sure `yt-dlp` and `whisper` commands are available in PATH. Whisper also requires FFmpeg.

7. Install and start Ollama, then download a model:

   ```bash
   ollama pull qwen2.5:3b
   ```

8. Start VidNest:

   ```bash
   npm start
   ```

9. Open **http://localhost:3000** in your browser.

## Optional configuration

PowerShell examples:

```powershell
$env:OLLAMA_URL="http://localhost:11434/api/chat"
$env:OLLAMA_MODEL="qwen2.5:3b"
npm start
```

If FFmpeg is not in PATH, set `FFMPEG_PATH` to the full path of `ffmpeg.exe`. You can set `YTDLP_COMMAND`, `WHISPER_COMMAND`, `WHISPER_MODEL`, `OLLAMA_URL` and `OLLAMA_MODEL` as environment variables.

## Project structure

```text
vidnest-project/
├── public/
│   ├── index.html       # Dashboard markup
│   ├── styles.css       # Responsive styling
│   └── app.js           # Frontend interactions and API calls
├── uploads/             # Uploaded source videos (created/used at runtime)
├── processed/           # FFmpeg outputs and caption files
├── server.js            # Express API and video processing
├── package.json
└── README.md
```

## Notes and limitations

- URL loading uses yt-dlp, so supported public video pages are downloaded to the VidNest server before preview and transcription. Support varies by site and can change. The app does not bypass DRM, login walls, or platform restrictions.
- AI answers are grounded in the audio transcript. Visual questions such as “what colour is the car?” need a separate video-frame vision model and are not guaranteed by this version.
- Large uploads use local disk space. Add authentication, storage quotas, cleanup jobs and rate limits before deploying publicly.
- This starter project is intended for local development. Do not expose it publicly without production security hardening.
