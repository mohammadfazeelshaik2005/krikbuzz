FROM node:24-slim

WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    DB_FILE=/app/data/live.sqlite \
    TRANSFORMERS_CACHE=/app/data/hf-cache \
    LOCAL_MODERATION_ENABLED=true \
    LOCAL_MODERATION_MODEL=Xenova/toxic-bert \
    LOCAL_MODERATION_ALLOW_DOWNLOAD=true \
    LOCAL_MODERATION_WORKER=true

# Install production dependencies deterministically from the lockfile.
COPY --chown=node:node package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# Copy application source (secrets are excluded via .dockerignore).
COPY --chown=node:node core.mjs redis.mjs ai.mjs moderation-local.mjs moderation-worker.mjs service.mjs server.mjs ./
COPY --chown=node:node db ./db
COPY --chown=node:node public ./public
COPY --chown=node:node drizzle ./drizzle
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node worker ./worker
COPY --chown=node:node .openai ./.openai

# Verify the production build and bake + smoke-test the quantized toxicity model on glibc.
RUN npm run build \
  && mkdir -p /app/data/hf-cache \
  && node scripts/prefetch-model.mjs \
  && chown -R node:node /app/data

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.mjs"]
