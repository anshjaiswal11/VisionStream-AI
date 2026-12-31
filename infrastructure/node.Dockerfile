FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY services services
COPY frontend frontend
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/node_modules node_modules
COPY --from=builder /app/dist dist
COPY --from=builder /app/frontend/dist frontend/dist
RUN mkdir /app/data && chown node:node /app/data
USER node
EXPOSE 3000
CMD ["node","dist/main.js"]
