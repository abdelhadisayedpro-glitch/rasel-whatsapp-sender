FROM node:22-slim

WORKDIR /app

# Install git only if a transitive dependency needs it
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY server.js ./
COPY lib ./lib
COPY public ./public

# Persistent directories for WhatsApp session & templates/queue store
RUN mkdir -p /app/auth_info /app/data

ENV NODE_ENV=production
ENV PORT=3000
ENV HOST=0.0.0.0

VOLUME ["/app/auth_info", "/app/data"]

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT||3000) + '/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
