FROM node:20-alpine

WORKDIR /app
COPY index.js package.json ./

# 云托管会注入 PORT；index.js 里是 process.env.PORT || 9000
ENV NODE_ENV=production
EXPOSE 80

CMD ["node", "index.js"]
