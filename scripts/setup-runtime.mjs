// Socle CPU de Brume, téléchargé au build :
//   src-tauri/native/runtime/sherpa  (sherpa-onnx-c-api.dll, onnxruntime.dll,
//                                     onnxruntime_providers_shared.dll) -> copié
//                                     à la racine des ressources (à côté de l'exe)
//   src-tauri/native/sherpa-onnx-cuda/lib (bibliothèques d'import .lib pour l'édition de liens)
//   src-tauri/native/llama-cpp/cpu  (llama-server.exe + bibliothèques CPU)
//
// Le paquet CUDA (fournisseur CUDA d'ONNX Runtime, runtime NVIDIA, llama.cpp
// CUDA) n'est plus téléchargé ici : l'application l'installe et le désinstalle
// à la demande quand on active « CPU + CUDA » dans Options ou dans l'assistant.
//
// Lancé par `npm run tauri dev` / `npm run tauri build` (hook `pretauri`) ou
// manuellement : node scripts/setup-runtime.mjs
// Idempotent : ne retélécharge que ce qui manque.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NATIVE_DIR = path.join(ROOT, "src-tauri", "native");
const SHERPA_CORE_DIR = path.join(NATIVE_DIR, "runtime", "sherpa");
const SHERPA_LIB_DIR = path.join(NATIVE_DIR, "sherpa-onnx-cuda", "lib");
const LLAMA_CPU_DIR = path.join(NATIVE_DIR, "llama-cpp", "cpu");
const TMP_DIR = path.join(NATIVE_DIR, ".setup-runtime-tmp");
const USER_AGENT = "brume-runtime-setup/1.0";
const TAR = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");

const SHERPA_VERSION = "v2.0.4";
const SHERPA_ARCHIVE = `sherpa-onnx-${SHERPA_VERSION}-cuda-12.x-cudnn-9.x-onnxruntime1.28.2-win-x64-cuda.tar.bz2`;
const SHERPA_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/${SHERPA_ARCHIVE}`;
const SHERPA_SHA256 = "86a80e72f1decb73cd287c811d95c9bacbd604c3957eefa51f53346484ec42e3";
const SHERPA_IMPORT_ARCHIVE = `sherpa-onnx-${SHERPA_VERSION}-win-x64-shared-MT-Release-lib.tar.bz2`;
const SHERPA_IMPORT_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_VERSION}/${SHERPA_IMPORT_ARCHIVE}`;
const SHERPA_IMPORT_SHA256 = "895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050";

// Le build CUDA embarque un onnxruntime.dll capable de charger le fournisseur
// CUDA plus tard ; sans le fournisseur, il tourne sur le processeur. On ne
// garde donc que le socle, pas onnxruntime_providers_cuda.dll ni le runtime NVIDIA.
const SHERPA_CORE_DLLS = [
  "sherpa-onnx-c-api.dll",
  "onnxruntime.dll",
  "onnxruntime_providers_shared.dll",
];
const SHERPA_IMPORT_LIB = "onnxruntime.lib";

const LLAMA_TAG = "b13394";
const LLAMA_CPU_ARCHIVE = `llama-${LLAMA_TAG}-bin-win-cpu-x64.zip`;
const LLAMA_CPU_URL = `https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_TAG}/${LLAMA_CPU_ARCHIVE}`;
const LLAMA_CPU_SHA256 = "a49c7332260ed37f4b95ca97b49329dd681bbf8e0afc0b7b8ed8a151b34c979b";

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 100 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function download(url, dest, label) {
  return new Promise((resolve, reject) => {
    const request = (currentUrl, redirects = 0) => {
      const req = https.get(
        currentUrl,
        { headers: { "User-Agent": USER_AGENT } },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            if (redirects >= 10) {
              reject(new Error("Too many redirects"));
              return;
            }
            const next = new URL(res.headers.location, currentUrl);
            if (next.protocol !== "https:") {
              reject(new Error(`Refusing non-HTTPS redirect to ${next.host}`));
              return;
            }
            request(next.toString(), redirects + 1);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`HTTP ${res.statusCode} for ${currentUrl}`));
            return;
          }
          const total = Number(res.headers["content-length"] || 0);
          const startedAt = Date.now();
          const hash = createHash("sha256");
          const out = fs.createWriteStream(dest);
          let received = 0;
          let lastPrint = 0;
          let failed = false;
          const fail = (err) => {
            if (failed) return;
            failed = true;
            out.destroy();
            res.destroy();
            reject(err);
          };
          out.on("error", fail);
          res.on("error", fail);
          res.on("data", (chunk) => {
            received += chunk.length;
            hash.update(chunk);
            const now = Date.now();
            if (now - lastPrint > 1500 || received === total) {
              lastPrint = now;
              const seconds = Math.max((now - startedAt) / 1000, 0.001);
              const percent = total ? ` (${Math.floor((received / total) * 100)}%)` : "";
              process.stdout.write(
                `\r  ${label}: ${formatBytes(received)} / ${total ? formatBytes(total) : "?"}${percent} — ${formatBytes(received / seconds)}/s   `
              );
            }
          });
          out.on("finish", () => {
            if (failed) return;
            process.stdout.write("\n");
            resolve({ bytes: received, sha256: hash.digest("hex") });
          });
          res.pipe(out);
        }
      );
      req.on("error", reject);
    };
    request(url);
  });
}

function extract(args) {
  if (!fs.existsSync(TAR)) {
    throw new Error(`Windows tar.exe not found at ${TAR}`);
  }
  const result = spawnSync(TAR, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tar.exe exited with code ${result.status}`);
  }
}

function listFilesRecursive(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFilesRecursive(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function cleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

async function fetchArchive(url, sha256, archiveName, label) {
  const archivePath = path.join(TMP_DIR, archiveName);
  const result = await download(url, archivePath, label);
  if (result.sha256 !== sha256) {
    throw new Error(
      `Checksum mismatch for ${archiveName} (expected ${sha256}, got ${result.sha256})`
    );
  }
  return archivePath;
}

function extractArchive(archivePath, name) {
  const dir = path.join(TMP_DIR, name);
  cleanDir(dir);
  fs.mkdirSync(dir, { recursive: true });
  extract(["-xf", archivePath, "-C", dir]);
  return dir;
}

async function ensureSherpaCore() {
  fs.mkdirSync(SHERPA_CORE_DIR, { recursive: true });
  fs.mkdirSync(SHERPA_LIB_DIR, { recursive: true });
  const missingCore = SHERPA_CORE_DLLS.filter(
    (file) => !fs.existsSync(path.join(SHERPA_CORE_DIR, file))
  );
  const hasCapiLib = fs.existsSync(path.join(SHERPA_LIB_DIR, "sherpa-onnx-c-api.lib"));
  const hasOnnxLib = fs.existsSync(path.join(SHERPA_LIB_DIR, SHERPA_IMPORT_LIB));

  if (missingCore.length === 0 && hasCapiLib && hasOnnxLib) {
    console.log("sherpa-onnx core (CPU) is already installed.");
    return;
  }

  console.log("\n==> sherpa-onnx core (CUDA-capable ONNX Runtime, CPU fallback)");
  const archivePath = await fetchArchive(
    SHERPA_URL,
    SHERPA_SHA256,
    SHERPA_ARCHIVE,
    "sherpa-onnx core"
  );
  const extractDir = extractArchive(archivePath, "sherpa");
  const files = listFilesRecursive(extractDir);
  for (const file of files) {
    const base = path.basename(file);
    const lower = base.toLowerCase();
    if (SHERPA_CORE_DLLS.includes(base)) {
      fs.copyFileSync(file, path.join(SHERPA_CORE_DIR, base));
    } else if (lower.endsWith(".lib")) {
      fs.copyFileSync(file, path.join(SHERPA_LIB_DIR, base));
    }
  }
  for (const required of SHERPA_CORE_DLLS) {
    if (!fs.existsSync(path.join(SHERPA_CORE_DIR, required))) {
      throw new Error(`The sherpa-onnx archive is missing ${required}`);
    }
  }
  console.log("  Installed sherpa-onnx core DLLs.");

  if (!fs.existsSync(path.join(SHERPA_LIB_DIR, SHERPA_IMPORT_LIB))) {
    console.log(`\n==> ${SHERPA_IMPORT_LIB} (import library)`);
    const importArchive = await fetchArchive(
      SHERPA_IMPORT_URL,
      SHERPA_IMPORT_SHA256,
      SHERPA_IMPORT_ARCHIVE,
      SHERPA_IMPORT_LIB
    );
    const importDir = extractArchive(importArchive, "sherpa-import");
    const lib = listFilesRecursive(importDir).find(
      (file) => path.basename(file).toLowerCase() === SHERPA_IMPORT_LIB
    );
    if (!lib) {
      throw new Error(`${SHERPA_IMPORT_ARCHIVE} does not contain ${SHERPA_IMPORT_LIB}`);
    }
    fs.copyFileSync(lib, path.join(SHERPA_LIB_DIR, SHERPA_IMPORT_LIB));
    console.log(`  Installed ${SHERPA_IMPORT_LIB}.`);
  }
}

async function ensureLlamaCpu() {
  fs.mkdirSync(LLAMA_CPU_DIR, { recursive: true });
  if (fs.existsSync(path.join(LLAMA_CPU_DIR, "llama-server.exe"))) {
    console.log("llama.cpp CPU is already installed.");
    return;
  }
  console.log(`\n==> llama.cpp CPU (${LLAMA_CPU_ARCHIVE})`);
  const archivePath = await fetchArchive(
    LLAMA_CPU_URL,
    LLAMA_CPU_SHA256,
    LLAMA_CPU_ARCHIVE,
    "llama.cpp CPU"
  );
  const extractDir = extractArchive(archivePath, "llama-cpu");
  const files = listFilesRecursive(extractDir);
  for (const file of files) {
    fs.copyFileSync(file, path.join(LLAMA_CPU_DIR, path.basename(file)));
  }
  if (!fs.existsSync(path.join(LLAMA_CPU_DIR, "llama-server.exe"))) {
    throw new Error("The llama.cpp CPU archive is missing llama-server.exe");
  }
  console.log("  Installed llama.cpp CPU.");
}

async function main() {
  if (process.platform !== "win32" || process.arch !== "x64") {
    throw new Error("Brume runtime setup is only available for Windows x64.");
  }
  cleanDir(TMP_DIR);
  fs.mkdirSync(TMP_DIR, { recursive: true });
  try {
    await ensureSherpaCore();
    await ensureLlamaCpu();
  } finally {
    try {
      cleanDir(TMP_DIR);
    } catch {
      // Nettoyage au mieux : le dossier temporaire ne gêne pas le build.
    }
  }
  console.log(
    "\nCPU runtime is ready. GPU (CUDA) is installed on demand from Brume's Options or setup."
  );
}

main().catch((err) => {
  console.error(`\nRuntime setup failed: ${err?.message ?? err}`);
  process.exitCode = 1;
});
