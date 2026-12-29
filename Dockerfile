FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci --omit=dev --no-audit --no-fund

COPY atlas.cjs evaluate.cjs elasticsearch-index.json world.json ./
COPY web/ ./web/

ENV HOST=:: PORT=8080 ONNX_THREADS=2 EMBED_BATCH_SIZE=4 MODEL_CACHE_DIR=/app/model-cache NODE_OPTIONS=--max-old-space-size=384
RUN mkdir /app/model-cache && chown node:node /app/model-cache
USER node
EXPOSE 8080
CMD ["node", "atlas.cjs", "start"]
