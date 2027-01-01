# Pin a release or a commit (sha-<commit>). `main` moves with every change.
ARG BRIDGE_IMAGE=ghcr.io/xiphux/cli-mcp-bridge:main
FROM ${BRIDGE_IMAGE}
# Installing needs root. The bridge itself must not run as root.
USER 0
# Keep this version in step with the Actual server.
RUN npm install -g @actual-app/cli@26.12.0
USER 1000
