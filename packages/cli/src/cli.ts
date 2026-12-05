/**
 * Stage 06B — CLI entry point (testable core).
 *
 * Exit codes:
 * - 0: command succeeded (envelope ok, valid definition, or vocabulary);
 * - 1: usage error (unknown command, missing flags, unreadable file,
 *      module without a recognizable definition export);
 * - 2: the VICT endpoint rejected the command (stable server code);
 * - 3: transport failure (endpoint unreachable/malformed);
 * - 4: `vict check` — the definition is INVALID (structured diagnostics);
 * - 5: `vict check` — unexpected execution error (module load crash).
 *
 * Local authoring commands (`check`, `vocabulary`) run server-free with the
 * authoritative compiler from `@victframework/application`; operator
 * commands and their exit-code behavior are unchanged.
 *
 * The binary never reads databases and never prints hostile values: flag
 * values are user input, and all server-derived output comes from the
 * bounded command envelopes.
 */

import { readFileSync, statSync } from 'node:fs';
import { VictCliError, VictHttpClient } from './client.js';
import { runDescriptionCommand } from './description.js';
import { runCheckCommand, runVocabularyCommand } from './check.js';
import {
  buildConfirmedPayload,
  buildPayload,
  buildPrepareEnvelope,
  CLI_COMMANDS,
  CONFIRM_FLAG,
  CONFIRM_KEY_FLAG,
  confirmationUsageGuidance,
  fillPath,
  parsePrepareRevision,
  resolveConfirmationMode,
  type CliCommandSpec,
} from './commands.js';

export interface VictCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

export interface VictCliOptions {
  /** Resolved endpoint URL (from --endpoint or VICT_ENDPOINT). */
  readonly endpoint?: string;
  /** Resolved bearer token (from --token or VICT_TOKEN). */
  readonly token?: string;
}

const USAGE = `vict — VICT operator/developer CLI (vict.cli@1)

Usage: vict <command> [positionals] [--flag value ...]

Connection:
  --endpoint URL     VICT server base URL (or $VICT_ENDPOINT)
  --token TOKEN      bearer token (or $VICT_TOKEN)
  --file PATH        JSON payload file for propose/publish/mutate commands
  --json             print the raw command envelope as JSON
  --key KEY          idempotency key for remote POST; reuse for the same attempt

Commands:
${Object.entries(CLI_COMMANDS)
  .map(([name, spec]) => `  ${name.padEnd(22)} ${spec.description}`)
  .join('\n')}

Local description tools (no server required):
  briefing <snapshot.json> [--json]  show source, coverage and structural entry points
  trace <snapshot.json> <key> <upstream|downstream> [--json]
          [--depth N] [--nodes N] [--edges N]  traverse declared relationships only

Local authoring tools (no server required):
  check <file> [--json]  compile an Application Definition and print
                         structured diagnostics (exit 0 valid, 4 invalid,
                         1 usage, 5 unexpected); TypeScript via Node's
                         built-in type stripping (erasable TS only)
  vocabulary [--json]    print the closed definition vocabulary derived
                         from the compiler's enforcement constants

The CLI consumes the versioned VICT command surface over HTTP only; it
never reads stores directly and never bypasses governance. The local
authoring commands compile only — they never execute author handlers.`;

function invalidDraftArguments(io: VictCliIo, jsonOut: boolean): 1 {
  const error = 'INVALID_DRAFT_ARGUMENTS';
  if (jsonOut) io.stdout(JSON.stringify({ ok: false, command: 'draft', error }));
  else io.stderr('vict: ' + error);
  return 1;
}

async function runDraftCommand(
  parsed: ReturnType<typeof parse>,
  io: VictCliIo,
  client: VictHttpClient,
): Promise<number> {
  const [verb, first, second] = parsed.positionals;
  const invalid = () => invalidDraftArguments(io, parsed.jsonOut);
  if (
    parsed.file !== undefined ||
    Object.keys(parsed.flags).some((field) => field !== 'endpoint' && field !== 'token') ||
    first === undefined ||
    (verb !== 'propose' && verb !== 'bind' && verb !== 'check' && verb !== 'apply')
  ) {
    return invalid();
  }

  let payload: Record<string, unknown>;
  if (verb === 'propose') {
    if (
      parsed.positionals.length !== 3 ||
      first.trim() === '' ||
      first.length > 2048 ||
      second === undefined ||
      !/^\d{1,5}$/.test(second) ||
      Number(second) > 65535
    ) {
      return invalid();
    }
    payload = { structuralKey: first, position: Number(second) };
  } else if (verb === 'bind') {
    if (
      parsed.positionals.length !== 3 ||
      first.trim() === '' ||
      first.length > 2048 ||
      second === undefined ||
      !/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(second)
    ) return invalid();
    payload = { structuralKey: first, bindingRevision: second };
  } else {
    if (
      parsed.positionals.length !== 2 ||
      !/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(first)
    ) {
      return invalid();
    }
    payload = { proposalHandle: first };
  }

  const command = 'draft ' + verb;
  const spec = CLI_COMMANDS[command]!;
  try {
    const raw = await client.request(spec.method, spec.path, { payload });
    const data = projectDraftResult(verb, raw, payload);
    if (data === undefined) return failDraftCommand('VICT_CLI_MALFORMED_RESPONSE', command, parsed.jsonOut, io);
    io.stdout(JSON.stringify(parsed.jsonOut ? { ok: true, command, data } : data, null, 2));
    return 0;
  } catch (error) {
    const received = error instanceof VictCliError ? error.code : 'VICT_CLI_TRANSPORT';
    const code = DRAFT_ERROR_CODES.has(received) ? received : 'VICT_CLI_UNKNOWN_ERROR';
    return failDraftCommand(code, command, parsed.jsonOut, io);
  }
}

const DRAFT_ERROR_CODES = new Set([
  'VICT_DRAFT_DENIED',
  'VICT_DRAFT_INVALID',
  'VICT_DRAFT_STALE',
  'VICT_DRAFT_UNAVAILABLE',
  'VICT_DRAFT_NOT_FOUND',
  'VICT_DRAFT_CANCELLED',
  'VICT_ACTOR_SCOPE_DENIED',
  'VICT_AUTH_TOKEN_MISSING',
  'VICT_AUTH_TOKEN_UNKNOWN',
  'VICT_AUTH_MALFORMED',
  'VICT_HTTP_ROUTE_UNKNOWN',
  'VICT_CLI_TRANSPORT',
  'VICT_CLI_MALFORMED_RESPONSE',
]);

function failDraftCommand(code: string, command: string, jsonOut: boolean, io: VictCliIo): number {
  if (jsonOut) io.stdout(JSON.stringify({ ok: false, command, error: code }));
  else io.stderr('vict: ' + code);
  return code === 'VICT_CLI_TRANSPORT' || code === 'VICT_CLI_MALFORMED_RESPONSE' ? 3 : 2;
}

function projectDraftResult(
  verb: 'propose' | 'bind' | 'check' | 'apply',
  data: Record<string, unknown>,
  payload: Record<string, unknown>,
) {
  const { draftRevision } = data;
  if (typeof draftRevision !== 'number' || !Number.isSafeInteger(draftRevision) || draftRevision < 0) {
    return undefined;
  }
  if (verb === 'apply') {
    const { status, editDigest } = data;
    return status === 'applied' && typeof editDigest === 'string' && /^[a-f0-9]{64}$/.test(editDigest)
      ? { status, draftRevision, editDigest }
      : undefined;
  }
  const { proposalHandle, candidateApplicationVersion, kind, fromIndex, toIndex } = data;
  const id = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
  if (
    typeof proposalHandle !== 'string' || !id.test(proposalHandle) ||
    typeof candidateApplicationVersion !== 'string' || !id.test(candidateApplicationVersion) ||
    (verb === 'check' && proposalHandle !== payload.proposalHandle)
  ) return undefined;

  if (kind === 'binding' && verb !== 'propose') {
    const { fromBindingRevision, toBindingRevision, candidateReleaseVersion } = data;
    if (
      typeof fromBindingRevision !== 'string' || !id.test(fromBindingRevision) ||
      typeof toBindingRevision !== 'string' || !id.test(toBindingRevision) ||
      fromBindingRevision === toBindingRevision ||
      (verb === 'bind' && toBindingRevision !== payload.bindingRevision) ||
      typeof candidateReleaseVersion !== 'string' || !id.test(candidateReleaseVersion)
    ) return undefined;
    return {
      kind, proposalHandle, draftRevision, fromBindingRevision, toBindingRevision,
      candidateApplicationVersion, candidateReleaseVersion,
    };
  }
  if (kind !== undefined || verb === 'bind') return undefined;

  const isIndex = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 65535;
  return isIndex(fromIndex) && isIndex(toIndex)
    ? { proposalHandle, draftRevision, fromIndex, toIndex, candidateApplicationVersion }
    : undefined;

}

class CliArgumentError extends Error {
  constructor(
    message: string,
    readonly command: string | undefined,
  ) {
    super(message);
  }
}

/** Parse argv into (command, flags, positionals, file, jsonOut). */
function parse(argv: readonly string[]): {
  command: string | undefined;
  flags: Record<string, string>;
  positionals: string[];
  file?: string;
  jsonOut: boolean;
} {
  const flags: Record<string, string> = {};
  const positionals: string[] = [];
  let file: string | undefined;
  let jsonOut = false;
  let index = 0;
  while (index < argv.length) {
    const arg = argv[index] as string;
    if (arg === '--json') {
      jsonOut = true;
      index += 1;
      continue;
    }
    if (arg === '--prepare') {
      // A value-free boolean: the PREPARE step of a receipt-gated command.
      flags['prepare'] = 'true';
      index += 1;
      continue;
    }
    if (arg === '--file') {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new CliArgumentError('--file requires a path.', positionals[0]);
      }
      file = value;
      index += 2;
      continue;
    }
    if (arg === '--endpoint' || arg === '--token') {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new CliArgumentError(
          arg === '--endpoint' ? '--endpoint requires a value.' : '--token requires a value.',
          positionals[0],
        );
      }
      flags[arg.slice(2)] = value;
      index += 2;
      continue;
    }
    if (arg.startsWith('--')) {
      const name = arg.slice(2);
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new CliArgumentError('An option requires a value.', positionals[0]);
      }
      flags[name] = value;
      index += 2;
      continue;
    }
    positionals.push(arg);
    index += 1;
  }
  return { command: positionals.shift(), flags, positionals, file, jsonOut };
}

/** Resolve the CLI command name: `"changeset get"` style two-word verbs. */
function resolveCommand(
  name: string | undefined,
  firstPositional: string | undefined,
):
  | {
      spec: CliCommandSpec;
      key: string;
      rest: string[];
    }
  | undefined {
  if (name === undefined) {
    return undefined;
  }
  const direct = CLI_COMMANDS[name];
  if (direct !== undefined) {
    return { spec: direct, key: name, rest: [] };
  }
  if (firstPositional !== undefined) {
    const compound = `${name} ${firstPositional}`;
    const spec = CLI_COMMANDS[compound];
    if (spec !== undefined) {
      return { spec, key: compound, rest: [] };
    }
  }
  return undefined;
}

/** Read a JSON payload file (bounded: 256 KiB, matching the HTTP limit). */
function readJsonFile(path: string): unknown {
  if (statSync(path).size > 256 * 1024) {
    throw new Error('Payload file exceeds the 256 KiB request limit.');
  }
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

/**
 * Run the CLI with the given argv. Returns the process exit code.
 */
export async function runVictCli(
  argv: readonly string[],
  io: VictCliIo,
  options: VictCliOptions = {},
): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    if (
      error instanceof CliArgumentError &&
      (error.command === 'briefing' || error.command === 'trace')
    ) {
      const errorCode = 'INVALID_DESCRIPTION_ARGUMENTS';
      if (argv.includes('--json'))
        io.stdout(JSON.stringify({ ok: false, command: error.command, error: errorCode }));
      else io.stderr('vict: ' + errorCode);
      return 1;
    }
    if (error instanceof CliArgumentError && error.command === 'draft') {
      return invalidDraftArguments(io, argv.includes('--json'));
    }
    io.stderr(`vict: ${(error as Error).message}`);
    io.stderr(USAGE);
    return 1;
  }
  if (parsed.command === undefined || parsed.command === 'help') {
    io.stdout(USAGE);
    return parsed.command === 'help' ? 0 : 1;
  }
  // Local authoring tools run server-free BEFORE the endpoint requirement;
  // every other command keeps its exact operator behavior below.
  if (parsed.command === 'briefing' || parsed.command === 'trace') {
    return runDescriptionCommand(
      parsed.command,
      parsed.positionals,
      parsed.flags,
      parsed.file,
      io,
      parsed.jsonOut,
    );
  }
  if (parsed.command === 'check') {
    return runCheckCommand(parsed.positionals, io, { jsonOut: parsed.jsonOut });
  }
  if (parsed.command === 'vocabulary') {
    return runVocabularyCommand(parsed.positionals, io, { jsonOut: parsed.jsonOut });
  }
  const endpoint = parsed.flags.endpoint ?? options.endpoint ?? process.env['VICT_ENDPOINT'];
  const token = parsed.flags.token ?? options.token ?? process.env['VICT_TOKEN'];
  if (endpoint === undefined || token === undefined) {
    io.stderr('vict: --endpoint and --token (or $VICT_ENDPOINT / $VICT_TOKEN) are required.');
    return 1;
  }
  if (parsed.command === 'draft') {
    return runDraftCommand(parsed, io, new VictHttpClient({ endpoint, token }));
  }
  const resolved = resolveCommand(parsed.command, parsed.positionals[0]);
  if (resolved === undefined) {
    io.stderr(`vict: unknown command '${parsed.command}'.`);
    io.stderr(USAGE);
    return 1;
  }
  const { spec, key } = resolved;
  const flags = { ...parsed.flags };
  const explicitPostKey = spec.method === 'POST' && spec.confirmation === undefined
    ? flags[CONFIRM_KEY_FLAG]
    : undefined;
  // Keep the existing generated fallback when no key is provided. Passing
  // a distinct key explicitly names a new attempt, not a replay of denial.
  if (explicitPostKey !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(explicitPostKey)) {
    io.stderr('vict: --key requires a bounded Idempotency-Key.');
    return 1;
  }
  // Stage 9 G2 — receipt-gated commands: the one-step shape is REPLACED.
  // Without exactly one of the two steps the command fails as a usage
  // error BEFORE any network call.
  if (spec.confirmation !== undefined) {
    const mode = resolveConfirmationMode(flags);
    if (mode === 'usage') {
      io.stderr(confirmationUsageGuidance(key));
      return 1;
    }
    if (mode === 'prepare') {
      try {
        parsePrepareRevision(flags['expectedRevision']);
      } catch (error) {
        io.stderr(`vict: ${(error as Error).message}`);
        return 1;
      }
    }
    if (mode === 'confirm') {
      const receiptId = flags[CONFIRM_FLAG] as string;
      if (!/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/.test(receiptId)) {
        io.stderr('vict: --confirm requires a bounded receipt id.');
        return 1;
      }
      try {
        fillPath(spec, flags);
      } catch (error) {
        io.stderr(`vict: ${(error as Error).message}`);
        return 1;
      }
    }
  }
  // Approval verbs map onto the two distinct approval commands.
  if (key === 'approval approve') {
    flags['decision'] = 'approved';
  } else if (key === 'approval decline') {
    flags['decision'] = 'declined';
  }
  // Positional arguments fill the declared positionals in order; for
  // compound commands the second word was consumed as the subcommand.
  const positionalArgs =
    parsed.positionals[0] !== undefined &&
    CLI_COMMANDS[`${parsed.command} ${parsed.positionals[0]}`] !== undefined
      ? parsed.positionals.slice(1)
      : parsed.positionals;
  spec.positionals.forEach((name, position) => {
    const value = positionalArgs[position];
    if (value !== undefined) {
      flags[name] = value;
    }
  });
  let fileJson: unknown;
  if (parsed.file !== undefined) {
    try {
      fileJson = readJsonFile(parsed.file);
    } catch (error) {
      io.stderr(`vict: ${(error as Error).message}`);
      return 1;
    }
  }
  let path: string;
  let payload: Record<string, unknown>;
  try {
    path = fillPath(spec, flags);
    payload =
      spec.confirmation !== undefined && resolveConfirmationMode(flags) === 'confirm'
        ? buildConfirmedPayload(spec, flags, fileJson)
        : buildPayload(spec, flags, fileJson);
  } catch (error) {
    io.stderr(`vict: ${(error as Error).message}`);
    return 1;
  }
  const client = new VictHttpClient({ endpoint, token });
  const confirmationMode =
    spec.confirmation !== undefined ? resolveConfirmationMode(flags) : undefined;
  try {
    let data: Record<string, unknown>;
    if (spec.method === 'GET') {
      data = await client.request('GET', path, { query: payload });
    } else if (confirmationMode === 'prepare') {
      const envelope = buildPrepareEnvelope(spec, flags, fileJson);
      data = await client.request('POST', spec.confirmation!.preparePath, {
        payload: envelope.payload,
        bodyMembers: {
          command: envelope.command,
          ...(envelope.expectedRevision !== undefined
            ? { expectedRevision: envelope.expectedRevision }
            : {}),
        },
      });
    } else if (confirmationMode === 'confirm') {
      data = await client.request('POST', path, {
        payload,
        idempotencyKey: flags['key'],
        bodyMembers: { confirmation: { receiptId: flags['confirm'] as string } },
      });
    } else {
      data = await client.request('POST', path, {
        payload,
        ...(explicitPostKey !== undefined ? { idempotencyKey: explicitPostKey } : {}),
      });
    }
    if (parsed.jsonOut) {
      io.stdout(JSON.stringify({ ok: true, command: key, data }, null, 2));
    } else {
      io.stdout(JSON.stringify(data, null, 2));
    }
    return 0;
  } catch (error) {
    if (error instanceof VictCliError) {
      io.stderr(`vict: ${error.message}`);
      if (error.code === 'VICT_CLI_TRANSPORT' || error.code === 'VICT_CLI_MALFORMED_RESPONSE') {
        return 3;
      }
      return 2;
    }
    io.stderr(`vict: the command failed.`);
    return 1;
  }
}
