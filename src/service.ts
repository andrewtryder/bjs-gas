import { type } from "arktype";
import { secretString } from "@prisma/composer/arktype";
import { rawHttpContract } from "@prisma/composer/http";
import node from "@prisma/composer/node";
import { compute, rawPostgres } from "@prisma/composer-prisma-cloud";

const apiInput = type({
  collectorSecret: secretString(),
  "honeybadgerApiKey?": secretString(),
});

export default compute({
  name: "bjsgasapi",
  deps: { db: rawPostgres() },
  input: apiInput,
  expose: { http: rawHttpContract },
  // Ship the whole dist/ tree (server.mjs + station data).
  build: node({
    module: import.meta.url,
    dir: "../dist",
    entry: "server.mjs",
  }),
});
