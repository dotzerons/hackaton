import { Buffer } from "buffer";

const g = globalThis as typeof globalThis & {
  global?: unknown;
  process?: {
    env?: Record<string, string | undefined>;
    browser?: boolean;
  };
  Buffer?: typeof Buffer;
};

if (typeof g.global === "undefined") {
  g.global = globalThis;
}

if (typeof g.process === "undefined") {
  g.process = { env: { NODE_ENV: "development" }, browser: true };
} else if (typeof g.process.browser === "undefined") {
  g.process.browser = true;
}

if (typeof g.Buffer === "undefined") {
  g.Buffer = Buffer;
}
