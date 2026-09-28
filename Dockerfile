FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
COPY web/package.json web/package.json
COPY worker/package.json worker/package.json
COPY server/package.json server/package.json
RUN npm ci

COPY web web
COPY worker worker
COPY server server
RUN npm run build --workspace web && npm run build --workspace server

FROM node:22-alpine AS server
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/sql ./server/sql
RUN mkdir -p /app/data/media && chown -R node:node /app
USER node
WORKDIR /app/server
CMD ["node", "dist/api.js"]

FROM nginx:1.27-alpine AS web
COPY server/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/web/dist /usr/share/nginx/html
