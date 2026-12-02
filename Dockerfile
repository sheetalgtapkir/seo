FROM node:22-bookworm

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm install

# Install Chromium and all required Linux system libraries
RUN npx playwright-core install --with-deps chromium

COPY . .
RUN npm run build

ENV PORT=8080
EXPOSE 8080

CMD ["npm", "start"]