FROM node:24-alpine

WORKDIR /app
COPY pi-sidecar/package.json pi-sidecar/package-lock.json ./
# OS updates; npm/corepack/yarn only for the install, the sidecar starts with node
RUN apk upgrade --no-cache \
 && npm ci --omit=dev \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm
COPY pi-sidecar/server.mjs ./server.mjs

ENV AI_AGENT_HOST=0.0.0.0
ENV AI_AGENT_PORT=3001
EXPOSE 3001

CMD ["node", "server.mjs"]
