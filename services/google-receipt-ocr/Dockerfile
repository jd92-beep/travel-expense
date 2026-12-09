FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node server.mjs start.mjs ./
USER node
CMD ["node", "start.mjs"]
