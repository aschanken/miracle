# Miracle in a container: for Windows (Docker Desktop) and servers. See docs/INSTALL.md.
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-bookworm-slim
# git keeps each project's history.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server ./server
COPY shared ./shared
COPY plugins ./plugins
COPY skills ./skills
COPY bin ./bin
COPY scripts ./scripts
COPY CHANGELOG.md LICENSE README.md ./
COPY --from=build /src/web/dist ./web/dist
# A Windows checkout may have CRLF line ends, which would break the "miracle" command.
RUN sed -i 's/\r$//' bin/miracle.mjs && chmod +x bin/miracle.mjs && ln -s /app/bin/miracle.mjs /usr/local/bin/miracle \
  && mkdir -p /data && chown node:node /data
ENV NODE_ENV=production MIRACLE_DATA=/data MIRACLE_HOST=0.0.0.0 MIRACLE_PORT=7440
USER node
VOLUME /data
EXPOSE 7440
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+process.env.MIRACLE_PORT+'/api/auth/state').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--import", "tsx", "server/index.ts"]
