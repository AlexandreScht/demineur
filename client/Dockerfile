FROM node:22-alpine
WORKDIR /app
COPY client/package.json client/package-lock.json* ./
RUN npm install
COPY client/ ./
ENV NEXT_TELEMETRY_DISABLED=1
EXPOSE 3000
CMD ["npm", "run", "dev", "--", "-H", "0.0.0.0", "-p", "3000"]
