FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY api.mjs queue.mjs worker.mjs hosted.mjs ./
COPY public ./public
USER node
ENV HOST=0.0.0.0
EXPOSE 8763
CMD ["node","api.mjs"]
