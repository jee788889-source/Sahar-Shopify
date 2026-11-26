FROM node:24-slim

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4120

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY . .

EXPOSE 4120

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4120) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["npm", "start"]
