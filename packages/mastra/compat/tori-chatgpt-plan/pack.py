"""Compile and pack a scoped ChatGPT plan adapter for the audited Tori runtime."""

import argparse
import base64
import gzip
import hashlib
import io
import json
import shutil
import subprocess
import tarfile
from pathlib import Path
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
BASE = "sha512-jpHWaqZ59CrDeVrjPIiSd4KEquZHIWkdLZjyxfuyXw3fD3kUO3RVzHyDyIUFuaam1U45AerjWRL9NnZHH7XqkQ=="
MODULE = "chatgpt-plan-text-model"
CODING_PLAN = "zai-coding-plan-reasoning"
MODULES = (MODULE, "provider-capabilities", "router-capability-evidence", CODING_PLAN)
OUTPUTS = tuple(f"package/dist/{module}.{suffix}" for module in MODULES for suffix in ("js", "js.map", "d.ts"))


def integrity(data):
    return "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode("ascii")


def archive_files(data):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for entry in archive:
            if entry.isfile():
                yield entry.name, (entry.mode, archive.extractfile(entry).read())
            elif not entry.isdir():
                raise ValueError("Expected regular package archive entries")


def build(base, modules, compiler, node, work):
    compiler_data = compiler.read_bytes()
    lock = json.loads((HERE.parents[3] / "package-lock.json").read_bytes())
    if integrity(compiler_data) != lock["packages"]["node_modules/typescript"]["integrity"]:
        raise ValueError("Expected lock-verified TypeScript 6.0.3")
    core = modules / "@mastra/core"
    if json.loads((core / "package.json").read_bytes())["version"] != "1.88.0-alpha.10":
        raise ValueError("Expected the installed Mastra Core 1.88.0-alpha.10")
    (work / "typescript").mkdir()
    (work / "typescript/package.json").write_text('{"type":"commonjs"}', encoding="utf-8")
    for name, (_, data) in archive_files(compiler_data):
        path = Path(name)
        if path.parent.as_posix() == "package/lib":
            (work / "typescript" / path.name).write_bytes(data)
    (work / "src").mkdir()
    for module in ("compatibility", "provider-summary", "public-reasoning"):
        name = module + ".d.ts"
        (work / "src" / name).write_bytes(base[f"package/dist/{name}"][1])
    for module in (MODULE, "router-capability-evidence"):
        shutil.copyfile(HERE / "src" / f"{module}.ts", work / "src" / f"{module}.ts")
    shutil.copyfile(HERE.parent / "tori-coding-plan" / "src" / f"{CODING_PLAN}.ts", work / "src" / f"{CODING_PLAN}.ts")
    shutil.copyfile(HERE.parents[1] / "src/provider-capabilities.ts", work / "src/provider-capabilities.ts")
    (work / "package.json").write_text('{"type":"module"}', encoding="utf-8")
    config = json.loads((HERE / "tsconfig.json").read_bytes())
    config["compilerOptions"]["typeRoots"] = [str(modules / "@types")]
    config["compilerOptions"]["paths"] = {
        "@mastra/core/llm": [str(core / "dist/llm/index.d.ts")],
    }
    (work / "tsconfig.json").write_text(json.dumps(config), encoding="utf-8")
    subprocess.run([node, "typescript/tsc.js", "-p", "tsconfig.json"], cwd=work, check=True)
    return {name: (work / "dist" / Path(name).name).read_bytes() for name in OUTPUTS}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("modules", type=Path, help="node_modules in the isolated Tori consumer")
    parser.add_argument("compiler", type=Path, help="TypeScript 6.0.3 archive")
    parser.add_argument("output", type=Path, nargs="?", help="Compare original members if omitted")
    parser.add_argument("--node", default="node")
    args = parser.parse_args()
    baseline = args.base.read_bytes()
    if integrity(baseline) != BASE:
        raise ValueError("Expected the guarded Windows compatibility archive")
    files = dict(archive_files(baseline))
    with TemporaryDirectory(prefix="vict-chatgpt-plan-") as scratch:
        built = build(files, args.modules.resolve(), args.compiler, args.node, Path(scratch))
    if args.output is None:
        for name, data in built.items():
            if not name.startswith("package/dist/" + MODULE + "."):
                continue
            if files[name][1] != data:
                raise ValueError("Original member differs: " + name)
            print(name, hashlib.sha256(data).hexdigest())
        return
    for name, data in built.items():
        files[name] = files.get(name, (0o644, b""))[0], data
    source_index = (HERE.parents[1] / "src/index.ts").read_text(encoding="utf-8")
    exports = source_index[source_index.index("export { createMastraProviderCapabilityResolver"):
                           source_index.index("// ---- Adapter compatibility marker")]
    compat_exports = """export { createMastraChatGPTPlanModelAdapter } from './chatgpt-plan-text-model.js';
export { describeMastraRouterModelCapabilities } from './router-capability-evidence.js';
"""
    for name, prefix in (("package/dist/index.js", exports.splitlines()[0]),
                         ("package/dist/index.d.ts", exports.strip())):
        mode, data = files[name]
        files[name] = mode, (compat_exports + prefix).encode("utf-8") + b"\n" + data
    with args.output.open("xb") as target:
        with gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                for name, (mode, data) in sorted(files.items()):
                    item = tarfile.TarInfo(name)
                    item.mode, item.size = mode, len(data)
                    archive.addfile(item, io.BytesIO(data))
    source = subprocess.check_output(["git", "-C", str(HERE), "rev-parse", "HEAD"], text=True).strip()
    print(json.dumps({"sourceCommit": source, "baseIntegrity": BASE, "integrity": integrity(args.output.read_bytes()), "changes": sorted((*OUTPUTS, "package/dist/index.js", "package/dist/index.d.ts"))}))


if __name__ == "__main__":
    main()
