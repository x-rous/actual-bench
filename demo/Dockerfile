# Demo image. Build from the repository root.
FROM node:24.24.0-alpine3.24 AS bench-build
WORKDIR /app
RUN apk add --no-cache python3 make g++
COPY package*.json ./
COPY scripts/copy-sqlite-wasm.mjs scripts/copy-pdfjs-assets.mjs ./scripts/
RUN npm ci --no-audit --no-fund
COPY next.config.ts tsconfig.json postcss.config.mjs jest.setup.ts ./
COPY src ./src
COPY public ./public
COPY demo/generate-metadata.cjs demo/seed-manifest.json ./demo/
# Keep the build within the Space builder's CPU and memory allocation. CI
# already type-checks every change, so skip Next's memory-heavy type check here.
ENV NEXT_TELEMETRY_DISABLED=1 CIRCLE_NODE_TOTAL=3 \
    TURBO_TASKS_AVAILABLE_PARALLELISM=2 RAYON_NUM_THREADS=2 \
    DEMO_SKIP_TYPECHECK=1
RUN node demo/generate-metadata.cjs && npm run build

FROM jhonderson/actual-http-api:26.12.1
USER root
# Refresh Alpine's own packages (musl, busybox, openssl) rather than relying on the
# snapshot the upstream image was built against. APK_REFRESH and what comes
# from edge are explained in docker/Dockerfile.prod. Unlike the Bench runtime, the
# upstream image also has musl-dev (g++ below needs it too), which pins musl to
# its own version, so musl-dev moves to edge in the same transaction.
ARG APK_REFRESH=
RUN echo "apk refresh: ${APK_REFRESH:-local}" \
 && apk upgrade --no-cache \
 && apk add --no-cache --upgrade \
      --repository=https://dl-cdn.alpinelinux.org/alpine/edge/main \
      'musl>=1.2.6-r6' 'musl-utils>=1.2.6-r6' 'musl-dev>=1.2.6-r6' \
      'busybox>=1.38.0-r12' 'busybox-binsh>=1.38.0-r12' 'ssl_client>=1.38.0-r12' \
 && apk add --no-cache python3 make g++ \
 && npm install -g @actual-app/sync-server@26.12.0
# The API image uses Node 22. Bench and its native modules are built with Node
# 24, so keep the two runtimes separate rather than mixing their ABIs.
COPY --from=bench-build /usr/local/bin/node /opt/bench-node/node
COPY --from=bench-build /app/.next-build/standalone /bench
COPY --from=bench-build /app/.next-build/static /bench/.next-build/static
COPY --from=bench-build /app/public /bench/public
COPY demo/seed-data /seed-data/actual
COPY --from=bench-build /app/demo/seed-bench.sqlite /seed-data/bench.sqlite
COPY demo/start.sh /start.sh
COPY demo/check-budgets.mjs /check-budgets.mjs
COPY demo/initialize-backup.mjs /initialize-backup.mjs
RUN chmod +x /start.sh
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
    ACTUAL_SERVER_URL=http://127.0.0.1:5006 \
    ACTUAL_BENCH_DB_PATH=/data/bench/actual-bench.sqlite \
    DEMO_MODE=1 DEMO_BASE_URL=http://127.0.0.1:5007 \
    DEMO_BUDGET_SYNC_ID=7d243b3e-d2dc-4863-be75-b1fd85b77c2b \
    DEMO_TRACKING_BUDGET_SYNC_ID=5e48dea9-96ef-4f5e-ba26-10a5af1e4da2
EXPOSE 7860
ENTRYPOINT ["/start.sh"]
