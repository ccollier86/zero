FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d
COPY framework.tgz /input/framework.tgz
WORKDIR /qualification
COPY package.json ./package.json
RUN bun install
COPY app ./app
COPY server ./server
COPY zero.config.ts ./zero.config.ts
COPY tsconfig.json ./tsconfig.json
RUN bun --no-env-file node_modules/@zero/framework/src/cli/run.ts build
EXPOSE 4319
CMD ["bun", "--no-env-file", "dist/server.js"]
