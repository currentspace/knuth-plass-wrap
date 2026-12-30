import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const serverDirectory = resolve("dist/server");
const hostingDirectory = resolve("dist/.openai");

mkdirSync(serverDirectory, { recursive: true });
mkdirSync(hostingDirectory, { recursive: true });

copyFileSync(
  resolve("sites/worker.js"),
  resolve(serverDirectory, "index.js"),
);
copyFileSync(
  resolve(".openai/hosting.json"),
  resolve(hostingDirectory, "hosting.json"),
);

// The demo bundles Justif from npm. Ship its license alongside the client.
const justifDir = dirname(fileURLToPath(import.meta.resolve("justif/package.json")));
copyFileSync(resolve(justifDir, "LICENSE"), resolve("dist/client/justif-LICENSE.txt"));
