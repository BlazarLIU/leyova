FROM node:22-alpine AS builder

WORKDIR /app

RUN corepack enable && corepack prepare pnpm@latest --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/
COPY apps/mcp-server/package.json ./apps/mcp-server/
COPY apps/web/package.json ./apps/web/

RUN pnpm install --frozen-lockfile

COPY apps/mcp-server ./apps/mcp-server
RUN pnpm -F @leyova/mcp-server build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV MCP_PORT=9101

RUN corepack enable && corepack prepare pnpm@latest --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/mcp-server/package.json ./apps/mcp-server/

RUN pnpm install --prod --frozen-lockfile --filter @leyova/mcp-server...

COPY --from=builder /app/apps/mcp-server/dist ./apps/mcp-server/dist

RUN chown -R node:node /app

USER node

EXPOSE 9101

CMD ["node", "apps/mcp-server/dist/index.js"]
