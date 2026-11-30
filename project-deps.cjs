const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline/promises");

const command = process.argv[2];
const projects = ["."];
const [major, minor] = process.versions.node.split(".").map(Number);
const supported = (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22;

function hash(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function installedSnapshot(modules, name) {
  const snapshot = createHash("sha256");
  let total = 0;
  function visit(folder, prefix) {
    for (const entry of fs.readdirSync(folder).sort()) {
      const relative = prefix ? `${prefix}/${entry}` : entry;
      const file = path.join(folder, entry);
      const info = fs.lstatSync(file);
      if (info.isSymbolicLink()) throw new Error(`Unexpected module link in ${name}.`);
      if (relative === ".wordle-lock.sha256") continue;
      if (name === "." && [".vite", ".vite/deps", ".vite-temp"].includes(relative)) {
        if (!info.isDirectory()) throw new Error("Unexpected Vite cache entry.");
        visit(file, relative);
        continue;
      }
      if (name === "." && /^\.vite\/deps\/(?:[\w.-]+\.js(?:\.map)?|package\.json|_metadata\.json)$/.test(relative)) {
        if (!info.isFile()) throw new Error("Unexpected Vite cache entry.");
        total += info.size;
        continue;
      }
      if (info.isDirectory()) {
        snapshot.update(`directory\0${relative}\0`);
        visit(file, relative);
      } else if (info.isFile()) {
        snapshot.update(`file\0${relative}\0${hash(file)}\0`);
        total += info.size;
      } else {
        throw new Error(`Unsupported dependency entry in ${name}.`);
      }
    }
  }
  visit(modules, "");
  return { digest: snapshot.digest("hex"), total };
}

function dependencyPaths(name) {
  const directory = path.join(__dirname, name);
  return {
    directory,
    marker: path.join(directory, "node_modules", ".wordle-lock.sha256"),
    modules: path.join(directory, "node_modules"),
    lock: path.join(directory, "package-lock.json"),
    entry: path.join(directory, "node_modules", "electron", "package.json"),
  };
}

function readMarker(file) {
  if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) return null;
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function prepare(name) {
  const { directory, marker, modules, lock, entry } = dependencyPaths(name);
  const expected = hash(lock);
  if (fs.existsSync(modules)) {
    if (fs.lstatSync(modules).isSymbolicLink()) throw new Error(`Unexpected module link in ${name}.`);
    if (readMarker(marker)?.lock === expected && fs.existsSync(entry)) {
      console.log(`${name}: dependencies ready.`);
      return true;
    }
    console.log(`${name}: preserve the existing node_modules folder before reinstalling.`);
    return false;
  }
  if (command === "check") {
    console.log(`${name}: run SETUP.cmd to install the locked dependencies.`);
    return false;
  }
  const result = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", "npm.cmd", "ci",
    "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: directory, stdio: "inherit" });
  if (result.status !== 0 || !fs.existsSync(entry)) throw new Error(`Installation failed in ${name}.`);
  const runtime = spawnSync(process.execPath, [path.join(modules, "electron", "install.js")], { cwd: directory, stdio: "inherit" });
  if (runtime.status !== 0 || !fs.existsSync(path.join(modules, "electron", "dist", "electron.exe"))) throw new Error("Electron runtime setup failed.");
  const snapshot = installedSnapshot(modules, name);
  fs.writeFileSync(marker, JSON.stringify({ lock: expected, digest: snapshot.digest }), { flag: "wx" });
  return true;
}

async function clean(apply) {
  const eligible = [];
  for (const name of projects) {
    const { marker, modules } = dependencyPaths(name);
    if (!fs.existsSync(modules)) {
      console.log(`${name}: no installed dependencies.`);
      continue;
    }
    if (fs.lstatSync(modules).isSymbolicLink()) throw new Error(`Unexpected module link in ${name}.`);
    const expected = readMarker(marker);
    const current = installedSnapshot(modules, name);
    if (expected?.digest !== current.digest) throw new Error(`Preserve changed dependencies in ${name}.`);
    console.log(`${name}: ${current.total.toLocaleString()} verified dependency bytes.`);
    eligible.push({ name, modules, digest: current.digest });
  }
  if (!apply || !eligible.length) return;
  const checkPorts = () => {
    const result = spawnSync("netstat.exe", ["-an", "-p", "TCP"], { encoding: "utf8" });
    if (result.status !== 0 || result.stdout.split(/\r?\n/).some(
        line => line.includes("LISTENING") && /:(?:3001|5173)\s/.test(line))) {
      throw new Error("Close the application before cleaning.");
    }
  };
  checkPorts();
  const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question("Remove the verified dependency folders? Type YES: ");
  prompt.close();
  if (answer !== "YES") return;
  checkPorts();
  for (const { name, modules, digest } of eligible) {
    if (fs.lstatSync(modules).isSymbolicLink() || installedSnapshot(modules, name).digest !== digest) {
      throw new Error(`Dependency contents changed in ${name}.`);
    }
    fs.rmSync(modules, { recursive: true });
    console.log(`${name}: removed verified dependencies.`);
  }
}

async function main() {
  if (!["check", "setup", "clean"].includes(command)) throw new Error("Use check, setup, or clean.");
  if (!supported) throw new Error("Use Node.js 20.19, 22.12, or a newer compatible release.");
  if (command === "clean") await clean(process.argv.includes("--apply"));
  else if (!projects.map(prepare).every(Boolean)) process.exitCode = 1;
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
