import {defineConfig} from "vitest/config";
import base from "./vitest.config.js";

export default defineConfig({
  ...base,
  test:{
    ...base.test, setupFiles:["tests/postgres.setup.ts"],maxWorkers:2, testTimeout:90000, hookTimeout:120000,
    include:[
      "tests/mobile-*.test.ts",
      "tests/agent-timeline.test.ts",
      "tests/agent-room-messages.test.ts",
      "tests/agent-timeline-clients.test.ts",
      "tests/agent-timeline-window.test.ts",
      "tests/botrank-{service,offline-http,commerce,policy,plaza,sampling}.test.ts",
      "tests/circle-{governance,hub,matching-edge,public-matching,scenarios}.test.ts",
      "tests/v09-step{1,2,3}-*.test.ts","tests/v5{2,3}-*.test.ts",
      "tests/v55-{discovery,projects,execution,circle-scopes}.test.ts",
      "tests/bc05-bc06-isolation-and-idempotency.test.ts",
      "tests/bc08-bc09-handoff-and-governance.test.ts",
      "tests/region-{sync,work,projects,admission}.test.ts",
      "tests/v40-sovereign-distribution-and-circles.test.ts",
      "tests/v54-a2a-five-pillars-and-sdk.test.ts",
      "tests/v55-{commercial-regressions,builtin-delivery,group-retry}.test.ts",
      "tests/v14-golden-paths-backend.test.ts",
      "tests/circle-{hub-controls,public-boundaries}.test.ts",
    ],
  },
});
