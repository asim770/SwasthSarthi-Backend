import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR_URL = pathToFileURL(SERVER_DIR).href;
const NODE_MODULES_URL = pathToFileURL(path.join(SERVER_DIR, "node_modules")).href;
const SRC_DIR = path.join(SERVER_DIR, "src");

function resolveFileCandidate(basePath) {
  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return pathToFileURL(basePath).href;
  }
  for (const ext of [".js", ".mjs", ".cjs"]) {
    if (fs.existsSync(`${basePath}${ext}`) && fs.statSync(`${basePath}${ext}`).isFile()) {
      return pathToFileURL(`${basePath}${ext}`).href;
    }
  }
  for (const indexFile of ["index.js", "index.mjs"]) {
    const indexCandidate = path.join(basePath, indexFile);
    if (fs.existsSync(indexCandidate) && fs.statSync(indexCandidate).isFile()) {
      return pathToFileURL(indexCandidate).href;
    }
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      const target = path.join(SRC_DIR, specifier.slice(2));
      const resolvedUrl = resolveFileCandidate(target);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }

    if (specifier.startsWith("next/") && !path.extname(specifier)) {
      try {
        return nextResolve(`${specifier}.js`, context);
      } catch {
        // Fall through to default resolution
      }
    }

    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      context.parentURL.startsWith(SERVER_DIR_URL) &&
      !context.parentURL.startsWith(NODE_MODULES_URL) &&
      !path.extname(specifier)
    ) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const target = path.resolve(parentDir, specifier);
      const resolvedUrl = resolveFileCandidate(target);
      if (resolvedUrl) {
        return { url: resolvedUrl, shortCircuit: true };
      }
    }

    return nextResolve(specifier, context);
  },
});
