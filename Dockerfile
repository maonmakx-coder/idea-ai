# ---- build ----
# full image: includes python3/make/g++ for native modules (better-sqlite3)
FROM node:24-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

# ---- run ----
FROM node:24-bookworm-slim
# ffmpeg renders the videos. The burned-in captions ask for "Noto Sans Arabic" / "Noto Sans",
# so only those two families are kept from fonts-noto-core (2.5 MB instead of 42 MB).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fonts-noto-core \
 && find /usr/share/fonts/truetype/noto -type f ! -name 'NotoSans-*' ! -name 'NotoSansArabic-*' -delete \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=8787 DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/package.json ./server/
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/client/dist ./client/dist
WORKDIR /app/server
EXPOSE 8787
CMD ["node", "dist/index.js"]
