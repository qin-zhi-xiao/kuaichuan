FROM node:20-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY index.js bindings.js ./

# 云托管会注入 PORT；index.js 里是 process.env.PORT || 9000
ENV NODE_ENV=production
ENV KC_STORE=cloudbase
EXPOSE 80

CMD ["node", "index.js"]
