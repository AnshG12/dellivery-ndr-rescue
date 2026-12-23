FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv libatomic1 libgomp1 \
    && python3 -m venv /opt/dellivery-speech \
    && /opt/dellivery-speech/bin/pip install --no-cache-dir --no-deps pocketsphinx==5.0.4 \
    && /opt/dellivery-speech/bin/pip install --no-cache-dir vosk==0.3.45 \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -c 'from urllib.request import urlretrieve; urlretrieve("https://alphacephei.com/vosk/models/vosk-model-small-en-in-0.4.zip", "/tmp/voice-slot.zip")' \
    && printf '%s  %s\n' 20663dcac4d5cb783a579c54d98339344a688e4ec6e1b4a4b059fd1235454cc7 /tmp/voice-slot.zip | sha256sum --check \
    && python3 -m zipfile -e /tmp/voice-slot.zip /opt/dellivery-models \
    && rm /tmp/voice-slot.zip
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir data && chown node:node data
USER node
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/app/data/rescue.sqlite ENABLE_WEB_VOICE=1 \
    VOICE_ASR_PYTHON=/opt/dellivery-speech/bin/python VOICE_SLOT_MODEL=/opt/dellivery-models/vosk-model-small-en-in-0.4
EXPOSE 3000
CMD ["node", "src/server.mjs"]
