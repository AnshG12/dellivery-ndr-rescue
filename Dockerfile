FROM node:22-bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && python3 -m venv /opt/dellivery-speech \
    && /opt/dellivery-speech/bin/pip install --no-cache-dir --no-deps pocketsphinx==5.0.4 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
RUN mkdir data && chown node:node data
USER node
ENV HOST=0.0.0.0 PORT=3000 DB_PATH=/app/data/rescue.sqlite ENABLE_WEB_VOICE=1 VOICE_ASR_PYTHON=/opt/dellivery-speech/bin/python
EXPOSE 3000
CMD ["node", "src/server.mjs"]
