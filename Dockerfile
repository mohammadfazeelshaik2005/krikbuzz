FROM node:24-alpine
WORKDIR /app
COPY package.json core.mjs ai.mjs service.mjs server.mjs ./
COPY public ./public
COPY drizzle ./drizzle
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV PORT=3000 DB_FILE=/app/data/live.sqlite
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node","server.mjs"]
