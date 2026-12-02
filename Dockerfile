# A dedicated GunGame server in Docker (Linux, a VPS): Node 22 + gg-server.mjs, no browser. How to run it: README.md
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json gg-server.mjs gg-game.mjs ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# glibc gives each of libdatachannel's threads its own memory arena: two are enough
ENV MALLOC_ARENA_MAX=2
WORKDIR /data
ENTRYPOINT ["node","/app/gg-server.mjs"]
CMD ["/data/gg-server.json"]
