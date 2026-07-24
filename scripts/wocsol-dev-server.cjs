#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const root = process.cwd();
const signalPath = path.join(root, ".wocsol", "runtime", "dev-restart.json");
const extraArgs = process.argv.slice(2);

let child = null;
let stopping = false;
let restarting = false;
let restartQueued = false;
let signalSignature = readSignalSignature();

function splitCommand(command) {
  const matches = String(command || "").match(/"([^"]*)"|'([^']*)'|[^\s]+/g) || [];
  return matches.map((part) => part.replace(/^["']|["']$/g, ""));
}

function readPackageDevArgs() {
  try {
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const parts = splitCommand(packageJson.scripts && packageJson.scripts.dev);
    const nextIndex = parts.findIndex((part) => {
      const normalized = part.replace(/\\/g, "/").toLowerCase();
      return normalized === "next" || normalized.endsWith("/next") || normalized.endsWith("/next.cmd");
    });

    if (nextIndex >= 0) {
      const args = parts.slice(nextIndex + 1);
      return args[0] === "dev" ? args : ["dev", ...args];
    }
  } catch {}

  return ["dev"];
}

function resolveNextBin() {
  try {
    return require.resolve("next/dist/bin/next", { paths: [root] });
  } catch (error) {
    console.error("Unable to resolve Next.js from this project. Run npm install and try again.");
    throw error;
  }
}

function readSignalSignature() {
  try {
    const stat = fs.statSync(signalPath);
    const contents = fs.readFileSync(signalPath, "utf8");
    return `${stat.mtimeMs}:${contents}`;
  } catch {
    return "";
  }
}

function isFinalizationPending() {
  try {
    const statusPath = path.join(root, ".wocsol", "runtime", "deferred-finalization-status.json");
    const status = JSON.parse(fs.readFileSync(statusPath, "utf8"));
    return status && status.status === "pending";
  } catch {
    return false;
  }
}

function startNextAfterFinalization() {
  if (isFinalizationPending()) {
    setTimeout(startNextAfterFinalization, 1000);
    return;
  }

  setTimeout(startNext, 700);
}

function startNext() {
  const nextBin = resolveNextBin();
  const args = [nextBin, ...readPackageDevArgs(), ...extraArgs];

  child = spawn(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
    env: {
      ...process.env,
      WOCSOL_DEV_SUPERVISOR: "1",
      WOCSOL_DEV_SUPERVISOR_PID: String(process.pid),
    },
  });

  child.on("exit", (code, signal) => {
    const wasRestarting = restarting;
    child = null;

    if (stopping) {
      process.exit(code ?? (signal ? 1 : 0));
      return;
    }

    restarting = false;
    restartQueued = false;

    if (isFinalizationPending()) {
      startNextAfterFinalization();
      return;
    }

    if (wasRestarting) {
      setTimeout(startNext, 700);
      return;
    }

    console.warn(
      `Next.js dev server exited${code === null ? "" : ` with code ${code}`}. Restarting it; press Ctrl+C to stop.`,
    );
    setTimeout(startNext, 1200);
  });
}

function requestRestart() {
  if (stopping || restarting || restartQueued) return;

  restartQueued = true;

  if (!child) return;

  restarting = true;
  restartQueued = false;
  child.kill("SIGTERM");

  setTimeout(() => {
    if (child) child.kill("SIGKILL");
  }, 5000).unref?.();
}

function pollRestartSignal() {
  const nextSignature = readSignalSignature();

  if (nextSignature && nextSignature !== signalSignature) {
    signalSignature = nextSignature;
    requestRestart();
  }
}

function shutdown(signal) {
  stopping = true;

  if (!child) {
    process.exit(0);
    return;
  }

  child.once("exit", () => process.exit(0));
  child.kill(signal);

  setTimeout(() => process.exit(0), 5000).unref?.();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

startNext();
setInterval(pollRestartSignal, 1000).unref?.();
