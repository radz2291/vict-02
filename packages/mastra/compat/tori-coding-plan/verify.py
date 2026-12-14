"""Rebuild the recovered module against its exact installed compatibility package."""

import argparse
from base64 import b64encode
from hashlib import sha256, sha512
import json
from pathlib import Path
import shutil
import subprocess
from tarfile import open as open_tar
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
SOURCE = "zai-coding-plan-reasoning"
CONSUMER = "9d45598ae1e7cf054ca4f4057315fd646373fbcc"
ARCHIVE = "victframework-mastra-0.4.0-rc.1-governed-skills-windows-archive.tgz"
CORE_VERSION = "1.88.0-alpha.10"
ARCHIVE_SHA256 = "f2a380dde4c6f08431804fa230126dfbdf22f70f1be496a33a644b11386e5dd5"
SOURCE_SHA256 = "bdea303098c03ae8e17059497fc331caa2f9f0f379c623a622e5046169024251"
OUTPUTS = {
    f"{SOURCE}.js": "e66a62dea303c4618d9f86b2619b0b1ba2bf13aa772ae47032f19aa76135fbf9",
    f"{SOURCE}.js.map": "6b2c60ee7a147923a688c5b615bd5bcc2f13635084a3dadf22c7cb2136d744cb",
    f"{SOURCE}.d.ts": "adb3ff19d8bb67628f53cae15ee580d63eef1009fb0ac19e207d954ab745c79e",
}


def require_equal(actual, expected, label):
    if actual != expected:
        raise SystemExit(f"{label} differs from the proof input")


def read_member(archive, name):
    member = archive.getmember(name)
    if not member.isfile():
        raise SystemExit(f"{name} must be a regular package member")
    with archive.extractfile(member) as file:
        return file.read()


def read_json(path):
    return json.loads(path.read_bytes())


def verify(consumer, typescript, node, work):
    modules = consumer / "node_modules"
    core = modules / "@mastra/core"
    lock = read_json(consumer / "package-lock.json")["packages"]
    core_pin = lock["node_modules/@mastra/core"]
    require_equal(core_pin["version"], CORE_VERSION, "Core lock version")
    require_equal(read_json(core / "package.json")["version"], CORE_VERSION, "Installed Core version")
    require_equal(read_json(modules / "@types/node/package.json")["version"], "26.6.11", "Node type version")
    archive_path = consumer / "vendor/stage04" / ARCHIVE
    require_equal(sha256(archive_path.read_bytes()).hexdigest(), ARCHIVE_SHA256, "Compatibility archive SHA-256")
    compiler_pin = read_json(HERE.parents[3] / "package-lock.json")["packages"]["node_modules/typescript"]
    require_equal(compiler_pin["version"], "6.0.3", "TypeScript lock version")
    compiler_sri = "sha512-" + b64encode(sha512(typescript.read_bytes()).digest()).decode("ascii")
    require_equal(compiler_sri, compiler_pin["integrity"], "TypeScript archive integrity")

    (work / "typescript").mkdir()
    (work / "typescript/package.json").write_text('{"type":"commonjs"}', encoding="utf-8")
    with open_tar(typescript, "r:gz") as archive:
        for member in archive.getmembers():
            path = Path(member.name)
            if member.isfile() and path.parent.as_posix() == "package/lib":
                (work / "typescript" / path.name).write_bytes(read_member(archive, member.name))

    main_declaration = core / "dist/llm/index.d.ts"
    core_archive = consumer / core_pin["resolved"].removeprefix("file:")
    core_sri = "sha512-" + b64encode(sha512(core_archive.read_bytes()).digest()).decode("ascii")
    require_equal(core_sri, core_pin["integrity"], "Core archive integrity")
    with open_tar(core_archive, "r:gz") as archive:
        require_equal(main_declaration.read_bytes(), read_member(archive, "package/dist/llm/index.d.ts"), "Core LLM declaration")

    (work / "src").mkdir()
    (work / "dist").mkdir()
    source = HERE / "src" / f"{SOURCE}.ts"
    require_equal(sha256(source.read_bytes()).hexdigest(), SOURCE_SHA256, "Recovered source SHA-256")
    shutil.copyfile(source, work / "src" / source.name)

    with open_tar(archive_path, "r:gz") as archive:
        for dependency in ("compatibility", "provider-summary", "public-reasoning"):
            for suffix, directory in (("d.ts", "src"), ("js", "dist")):
                name = f"{dependency}.{suffix}"
                (work / directory / name).write_bytes(read_member(archive, f"package/dist/{name}"))
        packed_outputs = {name: read_member(archive, f"package/dist/{name}") for name in OUTPUTS}

    (work / "package.json").write_text('{"type":"module"}', encoding="utf-8")
    settings = read_json(HERE / "tsconfig.json")
    settings["compilerOptions"]["typeRoots"] = [str(modules / "@types")]
    settings["compilerOptions"]["paths"] = {"@mastra/core/llm": [str(main_declaration)]}
    (work / "tsconfig.json").write_text(json.dumps(settings), encoding="utf-8")
    subprocess.run([node, "typescript/tsc.js", "--project", "tsconfig.json"], cwd=work, check=True)
    for name, expected_hash in OUTPUTS.items():
        built = (work / "dist" / name).read_bytes()
        require_equal(built, packed_outputs[name], f"Packed {name}")
        require_equal(sha256(built).hexdigest(), expected_hash, f"{name} SHA-256")
        print(f"Matched {name} {expected_hash}", flush=True)

    shutil.copyfile(HERE / "verify-boundary.mjs", work / "verify-boundary.mjs")
    subprocess.run([node, "verify-boundary.mjs", str(modules)], cwd=work, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("consumer", type=Path, help=f"Clean npm ci checkout of Tori {CONSUMER}")
    parser.add_argument("typescript", type=Path, help="TypeScript 6.0.3 npm archive")
    parser.add_argument("--node", default="node", help="Node.js 24.22.3 executable")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="vict-coding-plan-proof-") as scratch:
        verify(args.consumer.resolve(), args.typescript.resolve(), args.node, Path(scratch))


if __name__ == "__main__":
    main()
