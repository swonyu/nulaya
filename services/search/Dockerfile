ARG NODE_IMAGE=node:24-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY --chown=node:node services/search/package.json ./services/search/package.json
COPY --chown=node:node services/search/src ./services/search/src
COPY --chown=node:node packages/core/index.ts ./packages/core/index.ts
USER node
ENV HOST=0.0.0.0 PORT=8787
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "services/search/src/server.ts"]
