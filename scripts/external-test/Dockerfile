FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json ./web/package.json
RUN npm ci --omit=dev --ignore-scripts --workspaces=false
COPY src ./src
COPY skills ./skills
COPY config/show_teya_card.mjs ./config/
COPY scripts/external-test ./scripts/external-test
COPY test-bundle.json ./
CMD ["node","scripts/external-test/start.mjs"]
