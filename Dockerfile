FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev --no-audit --no-fund
COPY core.mjs redis.mjs ai.mjs service.mjs server.mjs ./
COPY db ./db
COPY public ./public
COPY drizzle ./drizzle
COPY scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV PORT=3000 DB_FILE=/app/data/live.sqlite
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node","server.mjs"]
