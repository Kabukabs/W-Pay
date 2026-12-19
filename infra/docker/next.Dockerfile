# Generic Next.js image for web, merchant-dashboard and admin-dashboard.
# Build with: --build-arg APP=web|merchant-dashboard|admin-dashboard
# and --build-arg NEXT_PUBLIC_API_URL=<public API origin>. The URL is inlined
# by next build; runtime environment variables cannot change the browser bundle.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS base
# Pick up Alpine security updates not yet baked into the pinned base digest.
RUN apk upgrade --no-cache
RUN corepack enable && corepack prepare pnpm@12.16.1 --activate
WORKDIR /repo

FROM base AS build
ARG APP=web
ARG NEXT_PUBLIC_API_URL
RUN test -n "$NEXT_PUBLIC_API_URL" || { echo "NEXT_PUBLIC_API_URL build argument is required"; exit 1; }
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json vitest.coverage.ts ./
COPY scripts/bundle-budget.json scripts/check-bundle-budget.mjs ./scripts/
COPY packages ./packages
COPY apps/${APP} ./apps/${APP}
RUN pnpm install --frozen-lockfile --filter @wpay/${APP}...
RUN pnpm --filter @wpay/${APP}... build
RUN pnpm prune --prod

FROM base AS runtime
ARG APP=web
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/packages ./packages
COPY --from=build /repo/apps/${APP} ./apps/${APP}
WORKDIR /repo/apps/${APP}
USER node
EXPOSE 3000
CMD ["pnpm", "exec", "next", "start", "-p", "3000"]
