"""Pack the governed skill delta into the audited Tori Mastra adapter archive."""
import argparse
import base64
import gzip
import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path


BASE = "sha512-7DspLBAT70db/jnwRGMQblS14J9EZz+D9jvNu63Dh/qQuiW+KkvJZp+CjwjX44a7pkv5e+4q/dhFBTGk3I+FyQ=="


def integrity(data):
    return "sha512-" + base64.b64encode(hashlib.sha512(data).digest()).decode()


def replacement(text, anchor, value):
    if text.count(anchor) != 1:
        raise ValueError("Audited adapter anchor differed: " + anchor.strip())
    return text.replace(anchor, value)


def patch_adapter(text):
    text = ("import { governedSkillToolNames, openGovernedSkills } from './governed-skills.js';\n" + text)
    changes = [
        ("    #managedContext;\n", "    #managedContext;\n    #governedSkills;\n"),
        ("        this.#threadCoordinator = config.threadCoordinator;\n",
         "        this.#threadCoordinator = config.threadCoordinator;\n"
         "        this.#governedSkills = config.governedSkills && Object.freeze({\n"
         "            workspaceId: config.governedSkills.workspaceId,\n"
         "            admit: config.governedSkills.admit.bind(config.governedSkills),\n"
         "        });\n"),
        ("        const execute = async () => {\n",
         "        let skills;\n        const execute = async () => {\n"),
        ("                    stream = await this.#agent.stream(inputText, {\n",
         "                    if (this.#governedSkills && !governedSkillToolNames.some(name => this.#pinnedToolNames.has(name))) {\n"
         "                        skills = await openGovernedSkills(this.#governedSkills, {\n"
         "                            actorId: request.actorId, threadId: request.threadId, turnId: request.turnId,\n"
         "                            agentProfileVersion: this.#metadata.agentProfileVersion,\n"
         "                            activationVersion: this.#activation.activationVersion,\n"
         "                        }, context.abortSignal, () => this.#toolBudgetGate() === 'allowed');\n"
         "                    }\n"
         "                    stream = await this.#agent.stream(inputText, {\n"
         "                        ...(skills ? { inputProcessors: [skills.processor] } : {}),\n"),
        ("return this.#pinnedToolNames.has(raw) ? raw : UNTRUSTED_TOOL_METADATA_PLACEHOLDER;",
         "return this.#pinnedToolNames.has(raw) ||\n"
         "                                (skills && governedSkillToolNames.some(name => name === raw))\n"
         "                                ? raw : UNTRUSTED_TOOL_METADATA_PLACEHOLDER;"),
        ("                await threadHandle.release();\n",
         "                await skills?.close().catch(() => this.#logger.error('skill-scope-close-failed'));\n"
         "                await threadHandle.release();\n"),
    ]
    for anchor, value in changes:
        text = replacement(text, anchor, value)
    return text


def patch_guarded_windows_storage(text):
    # The accepted guarded store is part of the audited binary-overlay base.
    # Keep its mmap setting scoped to Windows guarded trees. SQLite on Windows
    # can report successful VACUUM with the old physical tail still mapped.
    if text.count("const guarded = options.experimentalGuardedConversationTree;") != 1:
        raise ValueError("Audited guarded storage predicate differed.")
    return replacement(
        text,
        "        retention: retention,\n    });",
        "        retention: retention,\n"
        "        ...(guarded && process.platform === 'win32' ? { localPragmas: { mmapSize: 0 } } : {}),\n"
        "    });",
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base_archive", type=Path)
    parser.add_argument("compiled_skill_dir", type=Path)
    parser.add_argument("output_archive", type=Path)
    parser.add_argument("--windows-guarded-compaction", action="store_true",
                        help="Keep the guarded Windows SQLite file unmapped for cold compaction.")
    args = parser.parse_args()
    source = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    baseline = args.base_archive.read_bytes()
    if integrity(baseline) != BASE:
        raise ValueError("Expected the exact audited guarded Tori adapter archive.")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(baseline), mode="r:gz") as archive:
        for member in archive:
            if member.isfile():
                files[member.name] = (member.mode, archive.extractfile(member).read())
            elif not member.isdir():
                raise ValueError("The base archive contains an unsupported member kind.")

    edits = {
        "adapter.js": patch_adapter,
        "adapter.d.ts": lambda text:
            "import type { GovernedSkillPolicy } from './governed-skills.js';\n" +
            replacement(text, "    readonly managedMemory?: MastraMemoryService;\n",
                        "    readonly managedMemory?: MastraMemoryService;\n"
                        "    readonly governedSkills?: GovernedSkillPolicy;\n"),
        "index.d.ts": lambda text:
            "export type { GovernedSkill, GovernedSkillAdmission, GovernedSkillPolicy, "
            "GovernedSkillScope } from './governed-skills.js';\n" + text,
    }
    if args.windows_guarded_compaction:
        edits["storage.js"] = patch_guarded_windows_storage
    changes = []
    for filename, patch in edits.items():
        name = "package/dist/" + filename
        mode, data = files[name]
        files[name] = mode, patch(data.decode()).encode()
        changes.append(name)
    for filename in ("governed-skills.js", "governed-skills.d.ts"):
        name = "package/dist/" + filename
        files[name] = 0o644, (args.compiled_skill_dir / filename).read_bytes()
        changes.append(name)

    with args.output_archive.open("xb") as target:
        with gzip.GzipFile(filename="", fileobj=target, mode="wb", mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                for name, (mode, data) in sorted(files.items()):
                    entry = tarfile.TarInfo(name)
                    entry.mode, entry.size = mode, len(data)
                    archive.addfile(entry, io.BytesIO(data))
    print(json.dumps({"sourceCommit": source, "baseIntegrity": BASE,
                      "integrity": integrity(args.output_archive.read_bytes()), "changes": sorted(changes)}))


if __name__ == "__main__":
    main()
