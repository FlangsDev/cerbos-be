FROM node:25.2-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY src ./src
COPY nest-cli.json ./
COPY tsconfig.json ./
RUN npm run build

FROM ghcr.io/cerbos/cerbos:latest AS cerbos

FROM node:25.2-alpine

WORKDIR /app

COPY --from=cerbos /cerbos /usr/local/bin/cerbos
COPY --from=build /app/package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    POLICY_DIR=/policies \
    CERBOS_RUNNER=binary

USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]
