FROM node:lts-trixie-slim

WORKDIR /app

## System deps (minimal)
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends \
    ca-certificates \
    libstdc++6 \
 && rm -rf /var/lib/apt/lists/*

# Copy package files and install dependencies
COPY package.json package-lock.json* ./
RUN npm ci

# Copy source code
COPY . .

# Build the application, then drop npm/corepack/yarn: the server starts with node (CMD),
# npm is only needed for the build (vuln-scan: npm brings its own CVEs into the image)
RUN npm run build \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm

# Set environment variables
#EXPOSE 3010
ENV PORT=3010
ENV NODE_ENV=production

# Start the server
CMD ["node", "node_modules/next/dist/bin/next", "start"]
