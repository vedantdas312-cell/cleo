FROM node:24-bookworm-slim AS landing
WORKDIR /app
COPY package.json package-lock.json ./
COPY web/package.json ./web/package.json
RUN npm ci --ignore-scripts
COPY web ./web
RUN npm run web:build
COPY src/review ./src/review
RUN node --input-type=module -e "import {buildPlayer} from './src/review/build-player.ts'; import {writeFileSync} from 'node:fs'; writeFileSync('/app/player.js', await buildPlayer()); writeFileSync('/app/board.js', await buildPlayer('board'))"

FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates postgresql-15 gosu poppler-utils antiword catdoc util-linux tesseract-ocr tesseract-ocr-eng libreoffice-writer libreoffice-calc fonts-liberation2 bubblewrap ffmpeg file clamav clamav-freshclam && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY web/package.json ./web/package.json
RUN npm ci --omit=dev --ignore-scripts --workspaces=false
COPY src ./src
COPY --from=landing /app/player.js ./src/review/ownership-player.bundle.js
COPY --from=landing /app/board.js ./src/review/board-player.bundle.js
COPY --from=landing /app/dist/landing ./dist/landing
COPY skills ./skills
COPY scripts/start.ts ./scripts/
COPY scripts/container-entrypoint.sh scripts/container-run.sh ./scripts/
RUN chmod +x scripts/container-*.sh
ENV PATH="/usr/lib/postgresql/15/bin:${PATH}"
CMD ["/app/scripts/container-entrypoint.sh"]
ARG CLEO_BUILD_SHA=development
ENV CLEO_BUILD_SHA=${CLEO_BUILD_SHA}
