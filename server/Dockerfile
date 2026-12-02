FROM node:22-alpine
WORKDIR /app
COPY server/package.json server/package-lock.json* ./
RUN npm install
COPY server/ ./
EXPOSE 3005
CMD ["node", "index.js"]
