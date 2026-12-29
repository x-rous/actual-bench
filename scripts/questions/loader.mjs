import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Lets Node load Bench's own TypeScript as it is, so the questions go through the real code. Two parts are replaced: the budget is
 * the invented one, opened here instead of downloaded, and what runs in a worker thread runs in this one.
 */

export const ROOT = path.resolve(import.meta.dirname, "../..");
const ts = createRequire(path.join(ROOT, "package.json"))("typescript");
const STAND_INS = [[/runtime\/nodeHost$/, "offlineHost.mjs"], [/keptWorkers$/, "sameThread.mjs"]];

const fileAt = (base) => [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`, `${base}.json`].find((file) => fs.existsSync(file) && fs.statSync(file).isFile());

registerHooks({
  resolve(specifier, context, next) {
    const standIn = STAND_INS.find(([pattern]) => pattern.test(specifier));
    if (standIn) return { url: pathToFileURL(path.join(import.meta.dirname, standIn[1])).href, shortCircuit: true };
    if (specifier === "next/server") return next("next/server.js", context);
    const from = context.parentURL?.startsWith("file:") && !context.parentURL.includes("node_modules") ? path.dirname(fileURLToPath(context.parentURL)) : null;
    const file = specifier.startsWith("@/") ? fileAt(path.join(ROOT, "src", specifier.slice(2))) : specifier.startsWith(".") && from ? fileAt(path.resolve(from, specifier)) : null;
    return file ? { url: pathToFileURL(file).href, shortCircuit: true } : next(specifier, context);
  },
  load(url, context, next) {
    if (!/\.tsx?$/.test(url) || url.includes("node_modules")) return next(url, context);
    const fileName = fileURLToPath(url);
    const { outputText } = ts.transpileModule(fs.readFileSync(fileName, "utf8"), { fileName, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, jsx: ts.JsxEmit.ReactJSX } });
    return { format: "module", source: outputText, shortCircuit: true };
  },
});

export const load = (file) => import(pathToFileURL(path.join(ROOT, "src", file)).href);
