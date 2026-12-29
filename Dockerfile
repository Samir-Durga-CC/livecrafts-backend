# The backend on Railway (or any Docker host): ONE always-on process, its data on a volume at /data, and its own
# headless Chrome (LC_BROWSER=server, see src/serverChrome.ts). The Playwright image already has Chromium, the
# system libraries it needs, fonts and Node.
FROM mcr.microsoft.com/playwright:v1.63.0-noble

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssh-client && rm -rf /var/lib/apt/lists/*
# Claude Code, so chats and routines run here on the Claude token pasted in the browser (src/claudeCli.ts), with no
# computer connected. IS_SANDBOX: the container runs as root, which Claude Code otherwise refuses for some modes.
RUN npm install -g @anthropic-ai/claude-code && claude --version
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    LC_DATA_DIR=/data \
    LC_BROWSER=server \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    IS_SANDBOX=1

COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY web/package.json web/package-lock.json* web/
RUN cd web && npm install --include=dev
COPY . .
RUN cd web && npm run build && rm -rf node_modules

# Railway sets PORT; locally `docker run -p 8790:8790`.
EXPOSE 8790
CMD ["node", "server.js"]
