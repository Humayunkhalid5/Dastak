# Dastak API and worker image (same image, different command).
# Built for the free Oracle Cloud Always Free ARM VM, but runs anywhere Docker does.
FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY src ./src

# Uploaded images when STORAGE_DRIVER=local (mounted as a volume in compose).
RUN mkdir -p /app/storage/uploads && chown -R node:node /app
USER node

EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:5000/api/health >/dev/null || exit 1

CMD ["node", "src/server.js"]
