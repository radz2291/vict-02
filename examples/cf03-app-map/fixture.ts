import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  inspectAppAttempt,
  projectApplicationDescription,
  projectAppInspector,
  type NativeActionReceipt,
} from '@victframework/application';
import { checked } from '../../packages/scaffolder/src/composite.js';
import { createVictRenderer } from '@victframework/ui-svelte';
import { nativeOptions, recordId } from '../cf03-shift-desk/contracts.js';
import type {
  OpenSourceLocation,
  RevisionComparison,
  ScheduleRevision,
} from './inspection-types.js';
import { startShiftDesk } from '../cf03-shift-desk/host.js';

export function reply(res: ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}
export function loopback(req: IncomingMessage, port: number) {
  return (
    req.socket.remoteAddress === '127.0.0.1' &&
    req.headers.host === '127.0.0.1:' + port &&
    (!req.headers.origin || req.headers.origin === 'http://127.0.0.1:' + port) &&
    (!req.headers['sec-fetch-site'] ||
      ['same-origin', 'none'].includes(req.headers['sec-fetch-site']))
  );
}
export function safeEqual(given: string | undefined, wanted: string) {
  if (!given || given.length !== wanted.length) return false;
  return timingSafeEqual(
    createHash('sha256').update(given).digest(),
    createHash('sha256').update(wanted).digest(),
  );
}

async function payload(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (req.headers['content-type'] !== 'application/json') throw Error('Content type');
  let body = '';
  for await (const chunk of req) {
    body += String(chunk);
    if (Buffer.byteLength(body) > 2048) throw Error('Request size');
  }
  const value: unknown = JSON.parse(body);
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('Request shape');
  return value as Record<string, unknown>;
}

export async function openFixture(
  sourceRoot: string,
  dataDir: string,
  proof?: { port: number; secret: string; receiptKey: string },
) {
  const allowedSourceFiles = new Set([
    'app.yaml',
    'declarations/desk.yaml',
    'declarations/follow-up.yaml',
  ]);
  const fixtureKey = randomBytes(32).toString('hex');
  const sourceA = join(dataDir, 'saved-hour');
  const sourceB = join(dataDir, 'saved-minute');
  const copySources = (fromDir: string, toDir: string) =>
    cp(fromDir, toDir, {
      recursive: true,
      filter: (from) =>
        from === fromDir || basename(from) === 'declarations' || from.endsWith('.yaml'),
    });
  const freezeSources = (dir: string) =>
    new Map([...allowedSourceFiles].map((file) => [file, readFileSync(join(dir, file), 'utf8')]));
  await mkdir(sourceA);
  await copySources(sourceRoot, sourceA);
  const a = checked(sourceA, nativeOptions);
  const frozenA = freezeSources(sourceA);
  await mkdir(sourceB);
  await copySources(sourceA, sourceB);
  const scheduleFile = join(sourceB, 'declarations/follow-up.yaml');
  const rawSchedule = await readFile(scheduleFile, 'utf8');
  if (!rawSchedule.includes('intervalSeconds: 3600')) throw Error('Unexpected fixture source.');
  await writeFile(
    scheduleFile,
    rawSchedule.replace('intervalSeconds: 3600', 'intervalSeconds: 60'),
  );
  const b = checked(sourceB, nativeOptions);
  const frozenB = freezeSources(sourceB);
  const followUpPath = 'declarations/follow-up.yaml';
  function revisionFacts(
    compiled: typeof a,
    files: typeof frozenA,
    label: string,
  ): ScheduleRevision {
    const schedules = compiled.candidate.assembly.triggers;
    const tick = schedules.length === 1 ? schedules[0] : undefined;
    const sameFile = compiled.sourceEvidence.files.filter((entry) => entry.file === followUpPath);
    const bytes = files.get(followUpPath);
    if (
      !tick ||
      tick.kind !== 'utc-interval' ||
      !bytes ||
      sameFile.length !== 1 ||
      sameFile[0]?.sha256 !== createHash('sha256').update(bytes).digest('hex')
    ) {
      throw Error('Schedule source is not verified.');
    }
    return {
      label,
      appVersion: compiled.plan.applicationVersion,
      sourceDigest: sameFile[0].sha256,
      schedule: {
        id: tick.id,
        revision: tick.revision,
        intervalSeconds: tick.intervalSeconds,
        windowSeconds: tick.windowSeconds,
      },
    };
  }
  const savedFacts = revisionFacts(a, frozenA, 'Saved hourly baseline');
  const draftFacts = revisionFacts(b, frozenB, 'Checked one-minute draft');
  const app = await startShiftDesk({
    sourceRoot: sourceA,
    dataDir,
    renderer: createVictRenderer(),
    fixtureKey,
  });
  const initialGeneration = app.host.current()?.generation;
  if (!initialGeneration) throw Error('No initial Shift Desk generation.');
  // Keep source identity tied to the actual selection receipt. Changing an assembly
  // schedule may intentionally leave the base applicationVersion unchanged.
  const matchedSelections = new Map<string, typeof a>([[initialGeneration, a]]);
  const attempts = new Map<
    string,
    NativeActionReceipt & { attemptId: string; subjectKey: string; structureDigest: string }
  >();
  let keepSnapshot = false;
  let retained:
    { observation: Awaited<ReturnType<typeof app.host.inspect>>; generation: string } | undefined;
  let sourceLens: 'draft' | 'saved' | 'nonmatching' | 'absent' = 'saved';
  const readStructural = async () => {
    const current = app.host.current();
    if (!current) throw Error('No mounted Shift Desk.');
    const observed = await app.host.inspect();
    if (!observed.ok || app.host.current()?.generation !== current.generation)
      throw Error('Selection changed.');
    if (!keepSnapshot) retained = { observation: observed, generation: current.generation };
    const used = retained?.observation.ok ? retained.observation.artifact : observed.artifact;
    const selected = matchedSelections.get(current.generation);
    if (!selected || current.plan.applicationVersion !== selected.plan.applicationVersion)
      throw Error('Unknown fixture source.');
    const source =
      sourceLens === 'nonmatching' || sourceLens === 'draft' ? (selected === a ? b : a) : selected;
    const bytesSource = sourceLens === 'nonmatching' ? selected : source;
    const frozenBytes = bytesSource === a ? frozenA : frozenB;
    const projected = projectAppInspector({
      descriptionJson: JSON.stringify(used),
      compiledJson: JSON.stringify(projectApplicationDescription(selected.plan)),
      installed: {
        generation: current.generation,
        observedGeneration: retained?.generation ?? current.generation,
        releaseVersion: current.releaseVersion,
        appVersion: current.plan.applicationVersion,
        freshness: observed.artifact.snapshot.freshness,
        structureDigest: observed.artifact.structureDigest,
        ...(current.assembly ? { assembly: current.assembly } : {}),
      },
      ...(sourceLens === 'absent'
        ? {}
        : {
            source: {
              state: sourceLens === 'draft' ? ('draft' as const) : ('saved' as const),
              evidence: source.sourceEvidence,
              readFile: (file: string) => frozenBytes.get(file),
            },
          }),
    });
    // The alternate draft is inventoried, but is not evidence of installed source.
    const model =
      sourceLens === 'draft'
        ? {
            ...projected,
            layers: { ...projected.layers, source: { state: 'unavailable' as const } },
            entities: projected.entities.map((entity) =>
              entity.source.state === 'matched'
                ? { ...entity, source: { state: 'unavailable' as const } }
                : entity,
            ),
          }
        : projected;
    return {
      model,
      generation: current.generation,
      release: current.releaseVersion,
      digest: observed.artifact.structureDigest,
      schedule: current.assembly?.schedules[0],
      assemblyVersion: current.assembly?.assemblyVersion,
      selected,
    };
  };

  const keepAttempt = (
    attemptId: string,
    subjectKey: string | undefined,
    structureDigest: string,
    receipt?: NativeActionReceipt,
  ) => {
    if (!receipt || !subjectKey) throw Error('No native attempt evidence.');
    if (attempts.size >= 20) attempts.delete(attempts.keys().next().value!);
    attempts.set(attemptId, { ...receipt, attemptId, subjectKey, structureDigest });
  };
  const ok = (res: ServerResponse, data: unknown = {}) => reply(res, 200, data);
  const bad = (res: ServerResponse, status = 400) =>
    reply(res, status, { error: 'Fixture request refused.' });
  // Independent local test lane only. This listener is not mounted in the Vite inspector.
  const control = proof
    ? createServer((req, res) => {
        if (
          !loopback(req, proof.port) ||
          req.method !== 'POST' ||
          req.url !== '/trusted-fixture' ||
          !safeEqual(req.headers.authorization, 'Bearer ' + proof.secret)
        ) {
          bad(res, 403);
          return;
        }
        void (async () => {
          const args = await payload(req);
          switch (args.kind) {
            case 'capture': {
              const current = await readStructural();
              const { generation, release, digest, schedule } = current;
              ok(res, { generation, release, digest, schedule });
              break;
            }
            case 'retain':
              keepSnapshot = false;
              await readStructural();
              keepSnapshot = args.enabled === true;
              ok(res);
              break;
            case 'source':
              if (
                args.value === 'draft' ||
                args.value === 'saved' ||
                args.value === 'nonmatching' ||
                args.value === 'absent'
              ) {
                sourceLens = args.value;
                ok(res);
              } else bad(res);
              break;
            case 'select': {
              if (args.source !== 'original' && args.source !== 'changed') {
                bad(res);
                break;
              }
              const changed = await app.proofControl(fixtureKey, {
                kind: 'select',
                source: args.source,
              });
              if (!changed.ok || !changed.selection) {
                bad(res, 409);
                break;
              }
              matchedSelections.clear();
              matchedSelections.set(
                changed.selection.generation,
                args.source === 'original' ? a : b,
              );
              ok(res, changed.selection);
              break;
            }
            case 'act': {
              const current = await readStructural();
              const result = await app.host.dispatch(
                {
                  generation: current.generation,
                  actionId: 'shift.edit-desk',
                  recordId,
                  input: { status: 'SYNTHETIC_RECORD_MUST_NOT_REACH_MAP' },
                },
                'editor',
              );
              if (!result.ok) {
                bad(res, 409);
                break;
              }
              const attemptId = randomBytes(12).toString('hex');
              keepAttempt(
                attemptId,
                current.model.entities.find(
                  (entity) => entity.kind === 'action' && entity.localId === 'shift.edit-desk',
                )?.key,
                current.digest,
                result.receipt,
              );
              ok(res, { attemptId });
              break;
            }
            case 'tick': {
              const current = await readStructural();
              if (!current.schedule) {
                bad(res, 409);
                break;
              }
              const clock = await app.proofControl(fixtureKey, { kind: 'clock', now: args.at });
              if (!clock.ok || typeof args.at !== 'string') {
                bad(res);
                break;
              }
              const result = await app.tick(
                {
                  generation: current.generation,
                  scheduleId: current.schedule.id,
                  scheduleRevision: current.schedule.revision,
                  scheduledAt: args.at,
                },
                fixtureKey,
              );
              if (!result.ok) {
                bad(res, 409);
                break;
              }
              const attemptId = randomBytes(12).toString('hex');
              keepAttempt(
                attemptId,
                current.model.entities.find(
                  (entity) => entity.kind === 'trigger' && entity.localId === current.schedule?.id,
                )?.key,
                current.digest,
                result.result.receipt,
              );
              ok(res, { attemptId });
              break;
            }
            default:
              bad(res);
          }
        })().catch(() => {
          if (!res.headersSent) bad(res);
          else res.end();
        });
      })
    : undefined;
  if (control && proof) {
    try {
      await new Promise<void>((resolve, reject) => {
        control.once('error', reject);
        control.listen(proof.port, '127.0.0.1', resolve);
      });
    } catch (err) {
      await app.close();
      throw err;
    }
  }

  return {
    async structural() {
      return (await readStructural()).model;
    },
    async source(
      subject: string,
      generation: string,
      digest: string,
    ): Promise<OpenSourceLocation | { state: 'unavailable' }> {
      const { model, schedule, selected } = await readStructural();
      const installed = model.layers.installed;
      if (
        sourceLens !== 'saved' ||
        installed.state !== 'current' ||
        installed.generation !== generation ||
        installed.structureDigest !== digest
      )
        return { state: 'unavailable' };
      const item = model.entities.find((entry) => entry.key === subject);
      const source = item?.source;
      if (
        !item ||
        !source ||
        source.state !== 'matched' ||
        source.revisionState !== 'saved' ||
        !allowedSourceFiles.has(source.span.file)
      )
        return { state: 'unavailable' };
      // Only pre-approved fixture facts. No strings other than the two exact
      // declared purpose values, an ordinary structural label and portable spans.
      const purposes: Readonly<Record<string, string>> = {
        'shift.edit-desk': 'Save the current shift status through the governed desk resource.',
        'shift.run-follow-up':
          'Use the declared workflow to record one shift reminder for an authorized due occurrence.',
      };
      const purpose =
        source.purpose &&
        item.kind === 'action' &&
        Object.hasOwn(purposes, item.localId) &&
        purposes[item.localId] === source.purpose.text &&
        source.purpose.span.file === source.span.file
          ? source.purpose
          : undefined;
      const frozen = selected === a ? frozenA : frozenB;
      const lines = frozen.get(source.span.file)?.split(/\r?\n/u) ?? [];
      let excerpt: OpenSourceLocation['excerpt'];
      if (purpose) {
        const expected = "  'action:" + item.localId + "': " + purpose.text;
        if (lines[purpose.span.line - 1] === expected) {
          excerpt = { line: purpose.span.line, text: expected };
        }
      } else if (
        item.kind === 'trigger' &&
        item.localId === schedule?.id &&
        source.span.file === followUpPath &&
        [savedFacts.schedule.intervalSeconds, draftFacts.schedule.intervalSeconds].includes(
          schedule.intervalSeconds,
        )
      ) {
        const expected = '    intervalSeconds: ' + schedule.intervalSeconds;
        const matches = lines
          .slice(source.span.line - 1, source.span.endLine)
          .flatMap((text, idx) => (text === expected ? [source.span.line + idx] : []));
        if (matches.length === 1) excerpt = { line: matches[0]!, text: expected };
      }
      return {
        state: 'available',
        name: item.label,
        location: source.span,
        ...(excerpt ? { excerpt } : {}),
        ...(purpose ? { purpose: { text: purpose.text, location: purpose.span } } : {}),
      };
    },
    async compare(
      generation: string,
      digest: string,
    ): Promise<RevisionComparison | { state: 'unavailable' }> {
      const { model, schedule, assemblyVersion, selected } = await readStructural();
      const installed = model.layers.installed;
      const facts = selected === a ? savedFacts : draftFacts;
      if (
        installed.state !== 'current' ||
        installed.generation !== generation ||
        installed.structureDigest !== digest ||
        model.layers.assembly.state !== 'matched' ||
        model.layers.assembly.assemblyVersion !== assemblyVersion ||
        !schedule ||
        schedule.id !== facts.schedule.id ||
        schedule.revision !== facts.schedule.revision ||
        schedule.intervalSeconds !== facts.schedule.intervalSeconds ||
        schedule.windowSeconds !== facts.schedule.windowSeconds
      )
        return { state: 'unavailable' };
      return {
        state: 'available',
        saved: savedFacts,
        draft: draftFacts,
        selected: {
          ...facts,
          label: selected === a ? 'Selected: hourly baseline' : 'Selected: one-minute revision',
          generation,
          releaseVersion: installed.releaseVersion,
          assemblyVersion,
        },
      };
    },
    async attempt(req: IncomingMessage, attemptId: string, subjectKey: string) {
      const model = (await readStructural()).model;
      const cookie = /(?:^|;\s*)cf03_map_receipt=([a-f0-9]{48})(?:;|$)/.exec(
        req.headers.cookie ?? '',
      )?.[1];
      if (!proof || !safeEqual(cookie, proof.receiptKey)) return { state: 'denied' as const };
      return inspectAppAttempt(model, { attemptId, subjectKey }, () => {
        const receipt = attempts.get(attemptId);
        return receipt ? { state: 'observed' as const, receipt } : { state: 'absent' as const };
      });
    },
    async close() {
      if (control) await new Promise<void>((resolve) => control.close(() => resolve()));
      await app.close();
    },
  };
}
