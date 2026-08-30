FROM node:22-bookworm

WORKDIR /app

RUN apt-get update && \
    apt-get install -y git && \
    rm -rf /var/lib/apt/lists/*

RUN git clone https://github.com/decolua/9router.git .

RUN git fetch origin pull/3126/head:hosted-oauth && \
    git checkout hosted-oauth

COPY 0001-feat-oauth-relay-hosted-Codex-callback.patch /tmp/codex-oauth.patch
RUN git apply --check /tmp/codex-oauth.patch && \
    git apply /tmp/codex-oauth.patch && \
    git diff --check

COPY render-build-id.txt /app/public/render-build-id.txt

RUN git log -1 --oneline

RUN npm install
RUN npm run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=20128

EXPOSE 20128

CMD ["node", ".next/standalone/server.js"]
