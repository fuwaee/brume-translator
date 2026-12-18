// Copie les icônes de l'application (logo.png et icon.ico à la racine du projet)
// dans src-tauri/icons, sans aucune dépendance.
// Utilisation : node scripts/gen-icon.mjs

import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });

// Le logo fourni à la racine sert pour toutes les tailles et pour le .ico Windows.
const COPIES = [
  ["logo.png", "32x32.png"],
  ["logo.png", "128x128.png"],
  ["logo.png", "128x128@2x.png"],
  ["logo.png", "icon.png"],
  ["icon.ico", "icon.ico"],
];

for (const [source, name] of COPIES) {
  copyFileSync(join(root, source), join(outDir, name));
}

console.log(
  `Icônes copiées dans src-tauri/icons : ${COPIES.map(([, name]) => name).join(", ")}`
);
