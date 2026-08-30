FROM node:22-bookworm

WORKDIR /app

RUN apt-get update && \
    apt-get install -y git && \
    rm -rf /var/lib/apt/lists/*

RUN git clone https://github.com/decolua/9router.git .

# Checkout hosted OAuth implementation
RUN git fetch origin pull/3126/head:hosted-oauth && \
    git checkout hosted-oauth

RUN npm install
RUN npm run build

ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=20128

EXPOSE 20128

CMD ["node", ".next/standalone/server.js"]
