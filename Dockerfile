FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM node:22-slim AS smb
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip
COPY smb/requirements.txt ./
RUN pip install --no-cache-dir --target=/smb-lib -r requirements.txt

FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 \
  VSM_CONFIG_FILE=/data/config.json PYTHONPATH=/smb-lib PYTHONDONTWRITEBYTECODE=1
COPY --from=smb /smb-lib /smb-lib
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY smb ./smb
COPY demo ./demo
COPY docker/start.mjs ./start.mjs
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "start.mjs"]
