#!/usr/bin/env node
/**
 * Run a manifest-defined validation chain without relying on a chat turn.
 *
 * Start:  node scripts/run-validation-chain.mjs start --manifest /path/manifest.json
 * Status: node scripts/run-validation-chain.mjs status --manifest /path/manifest.json
 *
 * Manifest format:
 * {
 *   "outputDir": "/absolute/path/to/a/new/output-directory",
 *   "steps": [
 *     {
 *       "name": "typecheck",
 *       "command": "./node_modules/.bin/tsc",
 *       "args": ["--noEmit", "--pretty", "false", "--incremental", "false"],
 *       "timeoutSeconds": 180
 *     }
 *   ]
 * }
 *
 * Commands are executed directly without a shell. Each output directory is
 * single-use so a new run cannot overwrite the evidence from an earlier run.
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptPath), "..");
const HEARTBEAT_MS = 5000;
const TERMINATE_GRACE_MS = 5000;

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) throw new Error(`Unknown argument: ${token}`);
    const key = token.slice(2);
    if (!["manifest", "output-dir"].includes(key)) throw new Error(`Unknown option: ${token}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${token}`);
    options[key] = value;
    index += 1;
  }
  return options;
}

function resolveOutputDir(value) {
  if (!value || typeof value !== "string") throw new Error("manifest.outputDir is required");
  return path.resolve(repoRoot, value);
}

function loadManifest(manifestPath) {
  const absolutePath = path.resolve(process.cwd(), manifestPath);
  const manifest = JSON.parse(fs.readFileSync(absolutePath, "utf8"));
  if (!Array.isArray(manifest.steps) || manifest.steps.length === 0) {
    throw new Error("manifest.steps must contain at least one step");
  }
  const names = new Set();
  for (const step of manifest.steps) {
    if (!step || typeof step !== "object") throw new Error("Every step must be an object");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(step.name || "")) {
      throw new Error(`Invalid step name: ${step.name || "(missing)"}`);
    }
    if (names.has(step.name)) throw new Error(`Duplicate step name: ${step.name}`);
    names.add(step.name);
    if (typeof step.command !== "string" || !step.command) {
      throw new Error(`Step ${step.name} requires a command`);
    }
    if (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string")) {
      throw new Error(`Step ${step.name} requires an args string array`);
    }
    if (!Number.isInteger(step.timeoutSeconds) || step.timeoutSeconds < 1 || step.timeoutSeconds > 86400) {
      throw new Error(`Step ${step.name} requires timeoutSeconds between 1 and 86400`);
    }
  }
  return {
    outputDir: resolveOutputDir(manifest.outputDir),
    steps: manifest.steps.map((step) => ({
      name: step.name,
      command: step.command,
      args: step.args,
      timeoutSeconds: step.timeoutSeconds,
    })),
  };
}

function writeJson(filePath, value, exclusive = false) {
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, {
    encoding: "utf8",
    flag: exclusive ? "wx" : "w",
  });
}

function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  writeJson(temporaryPath, value);
  fs.renameSync(temporaryPath, filePath);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function outputDirFromOptions(options) {
  if (options["output-dir"]) return path.resolve(process.cwd(), options["output-dir"]);
  if (options.manifest) return loadManifest(options.manifest).outputDir;
  throw new Error("Provide --manifest or --output-dir");
}

function startChain(manifestPath) {
  const manifest = loadManifest(manifestPath);
  fs.mkdirSync(path.join(manifest.outputDir, "logs"), { recursive: true });
  const statusPath = path.join(manifest.outputDir, "status.json");
  const pidPath = path.join(manifest.outputDir, "runner.pid");
  const snapshotPath = path.join(manifest.outputDir, "manifest.snapshot.json");
  const startPath = path.join(manifest.outputDir, "start.json");
  for (const filePath of [statusPath, pidPath, snapshotPath, startPath]) {
    if (fs.existsSync(filePath)) {
      throw new Error(`Output directory has already been used: ${manifest.outputDir}`);
    }
  }
  writeJson(snapshotPath, manifest, true);

  const launcherLog = path.join(manifest.outputDir, "launcher.log");
  const logDescriptor = fs.openSync(launcherLog, "a");
  let child;
  try {
    child = spawn(process.execPath, [scriptPath, "run", "--manifest", snapshotPath], {
      cwd: repoRoot,
      detached: true,
      env: { ...process.env, VALIDATION_CHAIN_CHILD: "1" },
      stdio: ["ignore", logDescriptor, logDescriptor],
    });
  } finally {
    fs.closeSync(logDescriptor);
  }
  const startedAt = new Date().toISOString();
  writeJson(startPath, {
    state: "starting",
    pid: child.pid,
    startedAt,
    manifest: snapshotPath,
    statusPath,
  }, true);
  child.unref();
  console.log(JSON.stringify({
    state: "started",
    pid: child.pid,
    outputDir: manifest.outputDir,
    statusPath,
    launcherLog,
  }, null, 2));
}

function terminateProcessGroup(child, signal) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

async function runStep(step, outputDir) {
  const logPath = path.join(outputDir, "logs", `${step.name}.log`);
  const resultPath = path.join(outputDir, "logs", `${step.name}.json`);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const logDescriptor = fs.openSync(logPath, "w");
  const child = spawn(step.command, step.args, {
    cwd: repoRoot,
    detached: true,
    env: process.env,
    stdio: ["ignore", logDescriptor, logDescriptor],
  });
  fs.closeSync(logDescriptor);

  const result = await new Promise((resolve) => {
    let timedOut = false;
    let spawnError = null;
    let killTimer = null;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateProcessGroup(child, "SIGTERM");
      killTimer = setTimeout(() => terminateProcessGroup(child, "SIGKILL"), TERMINATE_GRACE_MS);
    }, step.timeoutSeconds * 1000);

    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (code, signal) => {
      clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ code, signal, timedOut, spawnError });
    });
  });

  const signalNumber = result.signal ? os.constants.signals[result.signal] : undefined;
  const exitCode = result.timedOut
    ? 124
    : result.code ?? (signalNumber ? 128 + signalNumber : 1);
  const record = {
    name: step.name,
    command: [step.command, ...step.args],
    cwd: repoRoot,
    startedAt,
    endedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - started),
    timeoutSeconds: step.timeoutSeconds,
    timedOut: result.timedOut,
    rawReturncode: result.code,
    signal: result.signal,
    shellExitCode: exitCode,
    passed: exitCode === 0 && !result.timedOut && !result.spawnError,
    error: result.spawnError ? result.spawnError.message : null,
    log: logPath,
  };
  writeJson(resultPath, record);
  return record;
}

async function runChain(manifestPath) {
  const manifest = loadManifest(manifestPath);
  const outputDir = manifest.outputDir;
  const statusPath = path.join(outputDir, "status.json");
  const pidPath = path.join(outputDir, "runner.pid");
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const stepResults = [];
  let currentStep = null;
  let state = "running";
  let exitCode = 0;
  let failureMessage = null;

  writeJson(pidPath, { pid: process.pid }, true);
  const writeStatus = () => {
    writeJsonAtomic(statusPath, {
      state,
      pid: process.pid,
      startedAt,
      heartbeatAt: new Date().toISOString(),
      currentStep,
      completedSteps: stepResults,
      durationMs: Math.round(performance.now() - started),
      exitCode: state === "running" ? null : exitCode,
      error: failureMessage,
    });
  };

  const heartbeat = setInterval(writeStatus, HEARTBEAT_MS);
  try {
    writeStatus();
    for (const step of manifest.steps) {
      currentStep = step.name;
      writeStatus();
      const result = await runStep(step, outputDir);
      stepResults.push(result);
      if (!result.passed) {
        state = "failed";
        exitCode = result.shellExitCode || 1;
        failureMessage = `Step ${step.name} failed`;
        break;
      }
    }
    if (state === "running") state = "passed";
  } catch (error) {
    state = "failed";
    exitCode = 1;
    failureMessage = error instanceof Error ? error.stack : String(error);
  } finally {
    clearInterval(heartbeat);
    currentStep = null;
    writeStatus();
  }
  return exitCode;
}

function showStatus(options) {
  const outputDir = outputDirFromOptions(options);
  const statusPath = path.join(outputDir, "status.json");
  const startPath = path.join(outputDir, "start.json");
  if (fs.existsSync(statusPath)) {
    const status = readJson(statusPath);
    console.log(JSON.stringify({ ...status, processAlive: isProcessAlive(status.pid), statusPath }, null, 2));
    return status.state === "failed" ? status.exitCode || 1 : 0;
  }
  if (fs.existsSync(startPath)) {
    const start = readJson(startPath);
    const alive = isProcessAlive(start.pid);
    console.log(JSON.stringify({
      ...start,
      state: alive ? "starting" : "failed",
      processAlive: alive,
      error: alive ? null : "Runner exited before writing status.json; inspect launcher.log",
    }, null, 2));
    return alive ? 0 : 1;
  }
  throw new Error(`No run found in ${outputDir}`);
}

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  if (!mode || !["start", "run", "status"].includes(mode)) {
    throw new Error("Usage: start|status --manifest <path>, or status --output-dir <path>");
  }
  const options = parseOptions(rest);
  if (mode === "start") {
    if (!options.manifest) throw new Error("start requires --manifest");
    startChain(options.manifest);
    return 0;
  }
  if (mode === "run") {
    if (!options.manifest) throw new Error("run requires --manifest");
    return runChain(options.manifest);
  }
  return showStatus(options);
}

try {
  const exitCode = await main();
  process.exitCode = exitCode;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
