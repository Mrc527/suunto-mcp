# Multi-user web service (claude.ai custom connector). Build: docker build -t suunto-mcp .
#
# The build stage always runs on the platform of the build machine. Its output is plain
# JavaScript (no native modules), so multi-platform images (linux/amd64, linux/arm64) build
# without running the compiler under emulation.
FROM --platform=$BUILDPLATFORM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY scripts ./scripts
COPY src ./src
COPY views ./views
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Pull deploys copy this folder out of the image (deploy/server/pull-deploy.sh).
COPY deploy/server ./deploy/server
RUN mkdir -p /data && chown node:node /data
# The commit and the CI run this image is built from (CI passes them); /healthz reports them.
# Last, so a new commit does not invalidate the layers above.
ARG REVISION=""
ARG BUILD=""
ENV REVISION=$REVISION \
    BUILD=$BUILD
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js", "--web"]
