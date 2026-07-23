import { copyFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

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
