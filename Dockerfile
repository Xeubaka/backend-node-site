# Backend: vanilla Node.js + built-in node:sqlite. Zero runtime npm dependencies,
# so there is no `npm install` step for production.
FROM node:22-alpine

WORKDIR /app

# Only package.json is needed (no runtime deps to install).
COPY package.json ./
COPY . .

# Data + upload dirs (also provided as volumes by docker-compose).
RUN mkdir -p /data /uploads

ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/app.db \
    UPLOAD_DIR=/uploads

EXPOSE 3000

# node:sqlite is behind the --experimental-sqlite flag on the Node 22 line.
CMD ["node", "--experimental-sqlite", "server.js"]
