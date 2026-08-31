FROM node:22-bookworm

WORKDIR /app

RUN apt-get update && \
    apt-get install -y git && \
    rm -rf /var/lib/apt/lists/*

RUN git clone --branch v0.5.59 --depth 1 https://github.com/decolua/9router.git . && \
    test "$(git rev-parse HEAD)" = "90b52e06ffd666b7929554211474d01588f6b1f8"

COPY 0001-fix-hosted-Codex-OAuth-and-model-probes.patch /tmp/codex-oauth.patch
COPY 0002-selective-provider-combo-transfer.patch /tmp/selective-transfer.patch
COPY 0003-count-initial-password-as-configured.patch /tmp/initial-password.patch
COPY 0004-ui-safety.patch /tmp/ui-safety.patch
RUN git apply --3way /tmp/codex-oauth.patch && \
    git apply --3way /tmp/selective-transfer.patch && \
    git apply --3way /tmp/initial-password.patch && \
    git apply --3way /tmp/ui-safety.patch && \
    git diff --check && git diff --cached --check && \
    ! git grep -n -E "relay_token|oauth relay|Automatic hosted Codex callback" -- src

COPY render-build-id.txt /app/public/render-build-id.txt
COPY tools/provider-migration.mjs /app/tools/provider-migration.mjs
COPY tools/provider-migration-entrypoint.sh /app/tools/provider-migration-entrypoint.sh
RUN chmod 755 /app/tools/provider-migration.mjs /app/tools/provider-migration-entrypoint.sh

RUN git log -1 --oneline

RUN npm install
RUN NODE_OPTIONS=--max-old-space-size=1280 npm run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=20128
ENV DATA_DIR=/app/data

EXPOSE 20128

CMD ["/app/tools/provider-migration-entrypoint.sh"]
