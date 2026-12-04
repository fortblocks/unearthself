/**
 * Test-only DOM harness for the leads desk render tests (CO-10, QA W3). Never imported by app code.
 * - jsdom globals, so React can mount and effects run.
 * - An in-thread module hook: "@/..." resolves into src/, .tsx and src .ts files are transpiled with TypeScript.
 * - Server functions and the router are replaced by fakes the test controls. No network, no send path: every
 *   server call goes to `deskFakes`, and an unset fake throws.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import ts from "typescript";

const SRC = new URL("../", import.meta.url);
const REACT_URL = import.meta.resolve("react");

type Fake = (...args: unknown[]) => unknown;
export const deskFakes: Record<string, Fake> = {};
(globalThis as Record<string, unknown>).__deskFakes = deskFakes;
(globalThis as Record<string, unknown>).__deskLoader = null;

function forwarding(names: string[]) {
  return names
    .map(
      (name) =>
        `export const ${name} = (...args) => { const fake = globalThis.__deskFakes[${JSON.stringify(name)}]; if (!fake) return Promise.reject(new Error("no fake for ${name}")); return fake(...args); };`,
    )
    .join("\n");
}

const STUBS: Record<string, string> = {
  "@/lib/leads-api": forwarding(["getLeadsBook", "importLeadsCompanies", "setLeadsMorningCount", "replaceLeadsCompanies", "saveLeadsCompany"]),
  "@/lib/desk-gmail": forwarding([
    "getChrisGmailDeskStatus",
    "issueChrisGmailCsrf",
    "disconnectChrisGmail",
    "previewDeskOutreach",
    "sendDeskOutreach",
    "sendDeskOutreachAll",
  ]),
  "@tanstack/react-router": `
    import { createElement } from ${JSON.stringify(REACT_URL)};
    export const createFileRoute = () => (options) => ({ options, useLoaderData: () => globalThis.__deskLoader });
    export const Link = ({ to, children, ...rest }) => createElement("a", { href: typeof to === "string" ? to : "#", ...rest }, children);
    export const useNavigate = () => () => undefined;
    export const useRouter = () => ({ invalidate: () => undefined, navigate: () => undefined });
    export const redirect = (value) => value;
  `,
  "@tanstack/react-start": `
    const chain = () => { const fn = () => Promise.reject(new Error("server fn not faked")); fn.handler = () => fn; fn.inputValidator = () => fn; fn.validator = () => fn; fn.middleware = () => fn; return fn; };
    export const createServerFn = () => chain();
    export const createServerOnlyFn = (fn) => fn;
    export const createIsomorphicFn = () => ({ server: () => ({ client: (fn) => fn }), client: (fn) => fn });
  `,
};

function fileFor(base: URL) {
  for (const ext of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
    const path = fileURLToPath(base) + ext;
    if (existsSync(path) && statSync(path).isFile()) return pathToFileURL(path).href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, next) {
    if (STUBS[specifier] != null) return { url: `desk-stub:${specifier}`, shortCircuit: true };
    if (specifier.startsWith("@/")) {
      const url = fileFor(new URL(specifier.slice(2), SRC));
      if (url) return { url, shortCircuit: true };
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith(SRC.href)) {
      const url = fileFor(new URL(specifier, context.parentURL));
      if (url) return { url, shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith("desk-stub:")) return { format: "module", source: STUBS[url.slice("desk-stub:".length)], shortCircuit: true };
    if (url.endsWith(".css")) return { format: "module", source: "export default {};", shortCircuit: true };
    if (url.startsWith(SRC.href) && (url.endsWith(".tsx") || url.endsWith(".ts"))) {
      const fileName = fileURLToPath(url);
      const out = ts.transpileModule(readFileSync(fileName, "utf8"), {
        fileName,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          isolatedModules: true,
          allowImportingTsExtensions: true,
        },
      });
      return { format: "module", source: out.outputText, shortCircuit: true };
    }
    return next(url, context);
  },
});

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/admin/leads", pretendToBeVisual: true });
const g = globalThis as Record<string, unknown>;
const win = dom.window as unknown as Record<string, unknown>;
for (const key of Object.getOwnPropertyNames(win)) {
  if (key in g || key.startsWith("_")) continue;
  try {
    g[key] = win[key];
  } catch {
    // Read-only globals stay Node's own.
  }
}
for (const key of ["window", "document", "navigator", "localStorage", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent", "MouseEvent", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: key === "window" ? dom.window : win[key], configurable: true, writable: true });
}
g.IS_REACT_ACT_ENVIRONMENT = true;
g.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
g.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
(dom.window as unknown as Record<string, unknown>).matchMedia = g.matchMedia;
(dom.window.HTMLElement.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => undefined;

export const window = dom.window;
export const document = dom.window.document;

/** Sets what Route.useLoaderData() returns. */
export function setLoaderData(value: unknown) {
  (globalThis as Record<string, unknown>).__deskLoader = value;
}
