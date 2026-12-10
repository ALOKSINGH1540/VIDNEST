
FROM node:22-bookworm-slim

WORKDIR /app

# Install FFmpeg and Python dependencies
RUN apt-get update && apt-get install -y \
    ffmpeg \
    python3 \
    python3-pip \
    python3-venv \
    && pip3 install --no-cache-dir --break-system-packages \
       yt-dlp \
       openai-whisper \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./

RUN npm install --omit=dev

COPY . .

ENV NODE_ENV=production
ENV WHISPER_COMMAND=whisper
ENV WHISPER_MODEL=base
ENV YTDLP_COMMAND=yt-dlp
ENV FFMPEG_PATH=ffmpeg

EXPOSE 3000

CMD ["npm", "start"]
