import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { resolve, join, dirname } from "node:path";
import { tmpdir } from "node:os";

const workspace = resolve(process.argv[2] ?? "../stage06-prepared");
const owned = resolve(process.argv[3] ?? ".");
const cache = resolve(process.argv[4] ?? "../npm-cache");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const hash = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
const rootLock = read(join(workspace, "package-lock.json"));
const registryExternals = [
  "svelte",
  "vite",
  "@sveltejs/vite-plugin-svelte",
  "@shadcn-svelte/primitives",
  "runed",
  "svelte-toolbelt",
  "bits-ui",
  "zod",
  "tsx",
];
const packages = [
  {
    id: "calibration",
    roots: ["application", "appdata-sqlite", "scaffolder", "sdk", "ui-svelte"],
  },
  {
    id: "shift",
    roots: [
      "application",
      "appdata-sqlite",
      "scaffolder",
      "sdk",
      "ui-svelte",
      "runtime",
      "store-sqlite",
      "mastra",
    ],
  },
];
const releasePolicy = readFileSync(
  join(workspace, "docs/RELEASE-COMPATIBILITY.md"),
  "utf8",
);
const releaseRecord = JSON.parse(
  releasePolicy.match(
    /```json\s*(\{[\s\S]*?"vict-release-set"[\s\S]*?\})\s*```/,
  )?.[1] ?? "{}",
)["vict-release-set"];
assert.ok(releaseRecord?.packages, "Missing frozen release membership");
const release = new Set(
  Object.keys(releaseRecord.packages).map((name) => name.split("/")[1]),
);
const packed = new Map();
const packs = join(owned, "packs");
mkdirSync(packs, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "cf03-stage06-products-"));
const out = {
  toolchain: {
    node: process.version,
    npm: execFileSync("npm", ["--version"], {
      cwd: workspace,
      encoding: "utf8",
    }).trim(),
  },
  releaseIdentity: releaseRecord.identity,
  frameworkCommit: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: workspace,
    encoding: "utf8",
  }).trim(),
  tree: execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: workspace,
    encoding: "utf8",
  }).trim(),
  workingChanges: execFileSync("git", ["status", "--porcelain"], {
    cwd: workspace,
    encoding: "utf8",
  }).trim(),
  lockSha256: hash(join(workspace, "package-lock.json")),
  work,
  packs: [],
  products: [],
};
if (process.env.CF03_REQUIRE_SHA) {
  assert.equal(out.frameworkCommit, process.env.CF03_REQUIRE_SHA);
  assert.equal(
    out.workingChanges,
    "",
    "Qualification requires a clean frozen source tree.",
  );
}
const save = () =>
  writeFileSync(
    join(owned, "package-proof.json"),
    JSON.stringify(out, null, 2) + "\n",
  );
const npm = (args, cwd) =>
  execFileSync("npm", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 180000,
    env: { ...process.env, npm_config_cache: cache },
  });
const closure = (roots) => {
  const found = new Set();
  function add(short) {
    if (found.has(short)) return;
    found.add(short);
    const m = read(join(workspace, "packages", short, "package.json"));
    for (const dep of Object.keys({ ...m.dependencies, ...m.peerDependencies }))
      if (dep.startsWith("@victframework/")) add(dep.split("/")[1]);
  }
  roots.forEach(add);
  return [...found].sort();
};
function pack(short) {
  if (packed.has(short)) return packed.get(short);
  const p = JSON.parse(
    npm(
      [
        "pack",
        "--offline",
        "--ignore-scripts",
        "--json",
        "--pack-destination",
        packs,
      ],
      join(workspace, "packages", short),
    ),
  )[0];
  const filename = join(packs, p.filename);
  const extract = mkdtempSync(join(work, "packed-"));
  execFileSync("tar", ["-xzf", filename, "-C", extract]);
  const row = {
    name: p.name,
    version: p.version,
    file: p.filename,
    sha256: hash(filename),
    integrity: p.integrity,
    path: filename,
    membership: release.has(short)
      ? "recorded-public-member"
      : "private-local-only",
    sourceTree: execFileSync("git", ["rev-parse", "HEAD:packages/" + short], {
      cwd: workspace,
      encoding: "utf8",
    }).trim(),
    files: p.files.map(({ path }) => path),
  };
  out.packs.push({ ...row, files: row.files.length });
  packed.set(short, { ...row, extract: join(extract, "package") });
  return packed.get(short);
}
for (const product of packages) {
  const merged = closure(product.roots).map(pack);
  const dir = join(work, product.id);
  mkdirSync(dir);
  const pins = Object.fromEntries([
    ...merged.map((p) => [p.name, p.version]),
    ...registryExternals.map((name) => [
      name,
      rootLock.packages["node_modules/" + name].version,
    ]),
  ]);
  if (product.id === "calibration") {
    const pinFile = join(work, "calibration-generator-pins.json");
    writeFileSync(pinFile, JSON.stringify(pins));
    const generated = execFileSync(
      process.execPath,
      [
        join(
          workspace,
          "examples/cf03-instruments/authoring/scaffold-calibration.mjs",
        ),
        dir,
        pinFile,
      ],
      { cwd: workspace, encoding: "utf8", timeout: 50000 },
    );
    writeFileSync(join(owned, "calibration-scaffold.json"), generated);
  } else {
    const fixture = join(dir, "examples/cf03-shift-desk");
    mkdirSync(fixture, { recursive: true });
    for (const name of [
      "README.md",
      "agent.ts",
      "app.yaml",
      "browser.ts",
      "contracts.ts",
      "declarations",
      "host.ts",
      "index.html",
      "verify-agent.mjs",
      "verify-browser.mjs",
      "verify-flow.mjs",
      "vite.config.ts",
    ])
      cpSync(
        join(workspace, "examples/cf03-shift-desk", name),
        join(fixture, name),
        { recursive: true },
      );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name: "installed-shift-desk-proof",
          private: true,
          type: "module",
          scripts: {
            start: "vite --config examples/cf03-shift-desk/vite.config.ts",
          },
        },
        null,
        2,
      ),
    );
  }
  const m = read(join(dir, "package.json"));
  m.dependencies = {
    ...Object.fromEntries(merged.map((row) => [row.name, "file:" + row.path])),
    ...Object.fromEntries(registryExternals.map((name) => [name, pins[name]])),
  };
  delete m.devDependencies;
  writeFileSync(join(dir, "package.json"), JSON.stringify(m, null, 2) + "\n");
  // Reuse the exact accepted external lock and add independently verified local tarballs.
  const external = Object.fromEntries(
    Object.entries(rootLock.packages).filter(
      ([key, p]) =>
        key.startsWith("node_modules/") &&
        !p.link &&
        !key.split("/").includes("@victframework"),
    ),
  );
  const local = Object.fromEntries(
    merged.map((p) => {
      const pManifest = read(join(p.extract, "package.json"));
      const metadata = Object.fromEntries(
        [
          "version",
          "dependencies",
          "optionalDependencies",
          "peerDependencies",
          "peerDependenciesMeta",
          "bin",
          "engines",
        ]
          .filter((key) => pManifest[key] !== undefined)
          .map((key) => [key, pManifest[key]]),
      );
      return [
        "node_modules/" + p.name,
        { ...metadata, resolved: "file:" + p.path, integrity: p.integrity },
      ];
    }),
  );
  writeFileSync(
    join(dir, "package-lock.json"),
    JSON.stringify({
      name: m.name,
      lockfileVersion: 3,
      requires: true,
      packages: {
        "": { name: m.name, dependencies: m.dependencies },
        ...external,
        ...local,
      },
    }),
  );
  const item = {
    id: product.id,
    dir,
    closure: merged.map((r) => r.name),
    status: "installing",
  };
  out.products.push(item);
  save();
  try {
    const finalLock = read(join(dir, "package-lock.json"));
    const acceptedIntegrities = new Set(
      Object.values(rootLock.packages)
        .filter((p) => p.integrity)
        .map((p) => p.integrity),
    );
    for (const [path, p] of Object.entries(finalLock.packages)) {
      if (!path) continue;
      assert.equal(p.link, undefined, "Unexpected workspace link " + path);
      if (!path.startsWith("node_modules/@victframework/"))
        assert.ok(
          acceptedIntegrities.has(p.integrity),
          "Third-party lock drift " + path,
        );
    }
    const install = npm(
      ["ci", "--offline", "--ignore-scripts", "--no-fund", "--no-audit"],
      dir,
    );
    writeFileSync(join(owned, product.id + "-install.log"), install);
    item.installed = [];
    for (const p of merged) {
      const prefix = join(dir, "node_modules", p.name);
      assert.equal(lstatSync(prefix).isSymbolicLink(), false);
      assert.ok(realpathSync(prefix).startsWith(realpathSync(dir) + "/"));
      const m = read(join(prefix, "package.json"));
      assert.equal(m.version, p.version);
      assert.equal(
        finalLock.packages["node_modules/" + p.name]?.integrity,
        p.integrity,
      );
      for (const rel of p.files)
        if (rel !== "package.json")
          assert.equal(
            hash(join(prefix, rel)),
            hash(join(p.extract, rel)),
            p.name + "/" + rel,
          );
      item.installed.push({
        name: p.name,
        version: p.version,
        verifiedFiles: p.files.length - 1,
      });
    }
    item.lockSha256 = hash(join(dir, "package-lock.json"));
    item.status = "npm offline ci passed";
  } catch (error) {
    item.status = "blocked";
    item.error = String(error.stderr ?? error.stack ?? error);
    writeFileSync(join(owned, product.id + "-install.log"), item.error);
  } finally {
    save();
  }
}
if (process.env.CF03_REQUIRE_SHA)
  assert.equal(
    execFileSync("git", ["status", "--porcelain"], {
      cwd: workspace,
      encoding: "utf8",
    }).trim(),
    "",
    "Source tree changed during recording.",
  );
console.log(JSON.stringify(out.products, null, 2));
if (out.products.some((product) => product.status !== "npm offline ci passed"))
  process.exitCode = 1;
