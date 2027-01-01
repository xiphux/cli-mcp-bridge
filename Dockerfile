# The bridge without any CLI. Extend it with the ones you need: see
# examples/actual/Dockerfile.

# On the machine's own architecture, whatever the image is for: the packages are
# plain JavaScript, and Node is unreliable under emulation.
FROM --platform=$BUILDPLATFORM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# The pnpm version comes from packageManager. --ignore-scripts because the only
# script is the one that installs the git hooks.
# hadolint ignore=DL3016
RUN npm install -g "$(node -p "require('./package.json').packageManager")" \
 && pnpm install --frozen-lockfile --prod --ignore-scripts

# npm stays, since most images built on this one install a CLI with it.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runtime
RUN apk upgrade --no-cache \
 && install -d -o 1000 -g 1000 /cache
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
ENV NODE_ENV=production
# Writable, for CLIs that keep local state. A volume mounted here starts with
# the same owner.
VOLUME /cache
EXPOSE 8080
USER 1000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s \
  CMD ["node", "/app/src/healthcheck.ts"]
CMD ["node", "/app/src/main.ts"]
