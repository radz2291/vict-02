import type { PoolClient } from 'pg';
import {
  createInMemoryStores,
  createInMemoryOrchestrationStore,
  InMemoryActorDirectory,
  InMemoryControlPlaneStore,
  InMemoryAgentTurnStore,
  InMemoryAgentToolInvocationStore,
  InMemoryAgentApprovalStore,
  InMemoryAgentStreamLedgerStore,
  InMemoryCommandIdempotencyStore,
  InMemoryCommandConfirmationReceiptStore,
  InMemoryAgentGovernanceStore,
  HostedCoordinationError,
  VictStoreError,
  type RuntimeStoreSnapshot,
  type ActorRecord,
  type HostedLease,
  type ActivationCatalog,
  type ExecutionStore,
  type OrchestrationStore,
  type AgentGovernanceStore,
  type ActorDirectory,
  type ControlPlaneStore,
  type AgentTurnStore,
  type AgentToolInvocationStore,
  type AgentApprovalStore,
  type AgentStreamLedgerStore,
  type CommandIdempotencyStore,
  type CommandConfirmationReceiptStore,
  type VictStores,
  type AgentControlStores,
  type ClaimReadyTokenCommand,
} from '@victframework/runtime';
import { PostgresDatabase, type PostgresStoresOptions } from './driver.js';
import { PostgresCoordinationStore } from './coordination.js';

export interface PostgresOperationalPorts extends VictStores, AgentControlStores {
  readonly orchestration: OrchestrationStore;
  readonly governance: AgentGovernanceStore;
}

export interface PostgresStoreSet extends PostgresOperationalPorts {
  readonly coordination: PostgresCoordinationStore;
  /** Bind each operation to an ownership generation in its actual write transaction. */
  forLease(lease: HostedLease): PostgresOperationalPorts;
  close(): Promise<void>;
  dispose(): Promise<void>;
}

interface OperationalSnapshot {
  readonly schema: 'vict.postgres-operational@1';
  readonly actors: readonly ActorRecord[];
  readonly snapshots: Record<string, RuntimeStoreSnapshot>;
}

const snapshotKeys = [
  'vict',
  'orchestration',
  'control',
  'turns',
  'invocations',
  'approvals',
  'streamLedger',
  'commandIdempotency',
  'commandConfirmationReceipts',
  'governance',
];

function checkBounds(value: unknown, db: PostgresDatabase): void {
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text, 'utf8') > db.maxSnapshotBytes)
    throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
  const pending: unknown[] = [value];
  let nodes = 0;
  while (pending.length) {
    const next = pending.pop();
    if (++nodes > db.maxStateNodes) throw new HostedCoordinationError('HOSTED_STATE_LIMIT');
    if (next && typeof next === 'object')
      for (const item of Object.values(next)) pending.push(item);
    // Operational state payloads are tagged JSON trees; count their real nodes,
    // not merely each payload string, so cardinality is independently bounded.
    if (
      next &&
      typeof next === 'object' &&
      'schema' in next &&
      next.schema === 'vict.runtime-store-snapshot@1' &&
      'payload' in next &&
      typeof next.payload === 'string'
    ) {
      try {
        pending.push(JSON.parse(next.payload));
      } catch {
        throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
      }
    }
  }
}

async function hydrate(value: unknown, db: PostgresDatabase, options: PostgresStoresOptions) {
  let stored: OperationalSnapshot | undefined;
  if (value !== null) {
    checkBounds(value, db);
    if (
      !value ||
      typeof value !== 'object' ||
      Object.keys(value).sort().join(',') !== 'actors,schema,snapshots' ||
      !('schema' in value) ||
      value.schema !== 'vict.postgres-operational@1' ||
      !('actors' in value) ||
      !Array.isArray(value.actors) ||
      !('snapshots' in value) ||
      !value.snapshots ||
      typeof value.snapshots !== 'object' ||
      Object.keys(value.snapshots).sort().join(',') !== [...snapshotKeys].sort().join(',')
    )
      throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
    stored = value as OperationalSnapshot;
  }
  const snapshots = stored?.snapshots;
  const vict = createInMemoryStores({ snapshot: snapshots?.vict, faults: options.faults });
  const orchestration = createInMemoryOrchestrationStore({
    snapshot: snapshots?.orchestration,
    faults: options.orchestrationFaults,
  });
  const actors = new InMemoryActorDirectory();
  for (const actor of stored?.actors ?? []) await actors.upsert(actor);
  const control = new InMemoryControlPlaneStore(snapshots?.control);
  const turns = new InMemoryAgentTurnStore(snapshots?.turns);
  const invocations = new InMemoryAgentToolInvocationStore(snapshots?.invocations);
  const approvals = new InMemoryAgentApprovalStore(snapshots?.approvals);
  const streamLedger = new InMemoryAgentStreamLedgerStore(snapshots?.streamLedger);
  const commandIdempotency = new InMemoryCommandIdempotencyStore(snapshots?.commandIdempotency);
  const commandConfirmationReceipts = new InMemoryCommandConfirmationReceiptStore(
    snapshots?.commandConfirmationReceipts,
  );
  const governance = new InMemoryAgentGovernanceStore(snapshots?.governance);
  const ports = {
    catalog: vict.catalog,
    execution: vict.execution,
    orchestration,
    actors,
    control,
    turns,
    invocations,
    approvals,
    streamLedger,
    commandIdempotency,
    commandConfirmationReceipts,
    governance,
  };
  return {
    ports,
    async snapshot(): Promise<OperationalSnapshot> {
      return {
        schema: 'vict.postgres-operational@1',
        actors: await actors.list(),
        snapshots: {
          vict: vict.exportSnapshot(),
          orchestration: orchestration.exportSnapshot(),
          control: control.exportSnapshot(),
          turns: turns.exportSnapshot(),
          invocations: invocations.exportSnapshot(),
          approvals: approvals.exportSnapshot(),
          streamLedger: streamLedger.exportSnapshot(),
          commandIdempotency: commandIdempotency.exportSnapshot(),
          commandConfirmationReceipts: commandConfirmationReceipts.exportSnapshot(),
          governance: governance.exportSnapshot(),
        },
      };
    },
  };
}

function invalidStoreArgument(): VictStoreError {
  return new VictStoreError(
    'VICT_STORE_INVALID_COMMAND',
    'A store argument is outside the persisted-value domain.',
    { operation: 'postgres.captureArguments' },
  );
}

function captureData(value: unknown, ancestors = new Set<object>(), depth = 0): unknown {
  if (depth > 128) throw invalidStoreArgument();
  if (
    value === null ||
    value === undefined ||
    ['string', 'number', 'boolean'].includes(typeof value)
  )
    return value;
  if (typeof value !== 'object') throw invalidStoreArgument();
  if (value instanceof Date) return new Date(value.getTime());
  const prototype = Object.getPrototypeOf(value);
  if (
    ancestors.has(value) ||
    (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null)
  )
    throw invalidStoreArgument();
  ancestors.add(value);
  // structuredClone would silently turn an arbitrary class instance into a plain
  // record. Preserve the strict neutral domain instead; only Date is its explicit
  // extension. Undefined optional fields remain available to semantic validation.
  const captured: Record<string, unknown> = Array.isArray(value)
    ? new Array(value.length)
    : Object.create(prototype);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw invalidStoreArgument();
    if (Array.isArray(value) && key === 'length') continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    if (!('value' in descriptor)) throw invalidStoreArgument();
    Object.defineProperty(captured, key, {
      value: captureData(descriptor.value, ancestors, depth + 1),
      enumerable: descriptor.enumerable,
      configurable: true,
      writable: true,
    });
  }
  ancestors.delete(value);
  return captured;
}

function captureArguments<T extends readonly unknown[]>(args: T): T {
  try {
    // Only top-level store-update callbacks retain executable handles. They are
    // invoked inside the transaction; no callback is ever persisted.
    return args.map((value) =>
      typeof value === 'function' ? value : captureData(value),
    ) as unknown as T;
  } catch {
    throw invalidStoreArgument();
  }
}

function captureClaimCommand(command: ClaimReadyTokenCommand): ClaimReadyTokenCommand {
  try {
    const { planner, ...data } = command;
    return {
      ...captureArguments([data] as const)[0],
      planner: Object.freeze({
        invocationIdFor: planner.invocationIdFor.bind(planner),
        attemptIdFor: planner.attemptIdFor.bind(planner),
        planFor: planner.planFor.bind(planner),
      }),
    };
  } catch {
    throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
  }
}

/**
 * Complete neutral store ports backed by a versioned bounded PostgreSQL state row.
 * Each semantic command hydrates the shared reference engine under a row lock,
 * applies exactly one command, then atomically commits the complete state. No
 * worker-local snapshot is authoritative and no external I/O belongs in a store
 * update callback. This intentionally serializes a bounded application namespace.
 */
export async function createPostgresStores(
  options: PostgresStoresOptions,
): Promise<PostgresStoreSet> {
  const db = new PostgresDatabase(options);
  try {
    await db.initialize(options.migrate === true);
  } catch (error) {
    await db.close();
    throw error;
  }
  const coordination = new PostgresCoordinationStore(db);
  const createPorts = (lease?: HostedLease): PostgresOperationalPorts => {
    async function execute<T>(
      work: (ports: PostgresOperationalPorts) => Promise<T>,
      write: boolean,
    ): Promise<T> {
      const operation = async (client: PoolClient): Promise<T> => {
        const state = await db.lockNamespace(client);
        const engine = await hydrate(state, db, options);
        const result = await work(engine.ports);
        if (write) {
          const snapshot = await engine.snapshot();
          checkBounds(snapshot, db);
          await client.query(
            `UPDATE ${db.schema}.operational SET snapshot=$2::jsonb,revision=revision+1 WHERE namespace=$1`,
            [db.namespace, JSON.stringify(snapshot)],
          );
        }
        return result;
      };
      const activeLease = lease ?? coordination.currentLease();
      return activeLease
        ? coordination.withFence(activeLease, operation)
        : db.transaction(operation);
    }
    const actors: ActorDirectory = {
      get: async (...args: Parameters<ActorDirectory['get']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.actors.get(...captured), false);
      },
      list: async (...args: Parameters<ActorDirectory['list']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.actors.list(...captured), false);
      },
      upsert: async (...args: Parameters<ActorDirectory['upsert']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.actors.upsert(...captured), true);
      },
    };
    const control: ControlPlaneStore = {
      saveChangeSet: async (...args: Parameters<ControlPlaneStore['saveChangeSet']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.saveChangeSet(...captured), true);
      },
      getChangeSet: async (...args: Parameters<ControlPlaneStore['getChangeSet']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.getChangeSet(...captured), false);
      },
      listChangeSets: async (...args: Parameters<ControlPlaneStore['listChangeSets']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listChangeSets(...captured), false);
      },
      updateChangeSet: async (...args: Parameters<ControlPlaneStore['updateChangeSet']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.updateChangeSet(...captured), true);
      },
      reviseChangeSetContent: async (
        ...args: Parameters<ControlPlaneStore['reviseChangeSetContent']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.reviseChangeSetContent(...captured), true);
      },
      recordChangeSetApproval: async (
        ...args: Parameters<ControlPlaneStore['recordChangeSetApproval']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.recordChangeSetApproval(...captured), true);
      },
      listChangeSetApprovals: async (
        ...args: Parameters<ControlPlaneStore['listChangeSetApprovals']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listChangeSetApprovals(...captured), false);
      },
      recordControlRun: async (...args: Parameters<ControlPlaneStore['recordControlRun']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.recordControlRun(...captured), true);
      },
      getControlRun: async (...args: Parameters<ControlPlaneStore['getControlRun']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.getControlRun(...captured), false);
      },
      recordOperationIntent: async (
        ...args: Parameters<ControlPlaneStore['recordOperationIntent']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.recordOperationIntent(...captured), true);
      },
      markOperationApplied: async (
        ...args: Parameters<ControlPlaneStore['markOperationApplied']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.markOperationApplied(...captured), true);
      },
      recordOperationReceipt: async (
        ...args: Parameters<ControlPlaneStore['recordOperationReceipt']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.recordOperationReceipt(...captured), true);
      },
      listOperationReceipts: async (
        ...args: Parameters<ControlPlaneStore['listOperationReceipts']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listOperationReceipts(...captured), false);
      },
      compareAndSetChangeSetStatus: async (
        ...args: Parameters<ControlPlaneStore['compareAndSetChangeSetStatus']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.compareAndSetChangeSetStatus(...captured), true);
      },
      publishRelease: async (...args: Parameters<ControlPlaneStore['publishRelease']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.publishRelease(...captured), true);
      },
      applyReleaseOperation: async (
        ...args: Parameters<NonNullable<ControlPlaneStore['applyReleaseOperation']>>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => {
          const apply = ports.control.applyReleaseOperation;
          if (!apply) throw new HostedCoordinationError('HOSTED_SCHEMA_MISMATCH');
          return apply.call(ports.control, ...captured);
        }, true);
      },
      getRelease: async (...args: Parameters<ControlPlaneStore['getRelease']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.getRelease(...captured), false);
      },
      listReleases: async (...args: Parameters<ControlPlaneStore['listReleases']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listReleases(...captured), false);
      },
      selectRelease: async (...args: Parameters<ControlPlaneStore['selectRelease']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.selectRelease(...captured), true);
      },
      getSelectedRelease: async (...args: Parameters<ControlPlaneStore['getSelectedRelease']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.getSelectedRelease(...captured), false);
      },
      listReleaseSelections: async (
        ...args: Parameters<ControlPlaneStore['listReleaseSelections']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listReleaseSelections(...captured), false);
      },
      appendAuditEvent: async (...args: Parameters<ControlPlaneStore['appendAuditEvent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.appendAuditEvent(...captured), true);
      },
      listAuditEvents: async (...args: Parameters<ControlPlaneStore['listAuditEvents']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.control.listAuditEvents(...captured), false);
      },
    };
    const turns: AgentTurnStore = {
      createTurnIntent: async (...args: Parameters<AgentTurnStore['createTurnIntent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.createTurnIntent(...captured), true);
      },
      getTurn: async (...args: Parameters<AgentTurnStore['getTurn']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.getTurn(...captured), false);
      },
      listTurns: async (...args: Parameters<AgentTurnStore['listTurns']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.listTurns(...captured), false);
      },
      listOpenTurns: async (...args: Parameters<AgentTurnStore['listOpenTurns']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.listOpenTurns(...captured), false);
      },
      startTurn: async (...args: Parameters<AgentTurnStore['startTurn']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.startTurn(...captured), true);
      },
      awaitApproval: async (...args: Parameters<AgentTurnStore['awaitApproval']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.awaitApproval(...captured), true);
      },
      resumeTurn: async (...args: Parameters<AgentTurnStore['resumeTurn']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.resumeTurn(...captured), true);
      },
      recordTurnCorrelation: async (
        ...args: Parameters<AgentTurnStore['recordTurnCorrelation']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.recordTurnCorrelation(...captured), true);
      },
      completeTurn: async (...args: Parameters<AgentTurnStore['completeTurn']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.completeTurn(...captured), true);
      },
      recordCancelIntent: async (...args: Parameters<AgentTurnStore['recordCancelIntent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.recordCancelIntent(...captured), true);
      },
      hasCancelIntent: async (...args: Parameters<AgentTurnStore['hasCancelIntent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.hasCancelIntent(...captured), false);
      },
      reconcileTurn: async (...args: Parameters<AgentTurnStore['reconcileTurn']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.reconcileTurn(...captured), true);
      },
      listCancelIntents: async (...args: Parameters<AgentTurnStore['listCancelIntents']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.turns.listCancelIntents(...captured), false);
      },
    };
    const invocations: AgentToolInvocationStore = {
      allocateTurnToolSlot: async (
        ...args: Parameters<AgentToolInvocationStore['allocateTurnToolSlot']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.allocateTurnToolSlot(...captured), true);
      },
      recordInvocationIntent: async (
        ...args: Parameters<AgentToolInvocationStore['recordInvocationIntent']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.recordInvocationIntent(...captured), true);
      },
      getInvocation: async (...args: Parameters<AgentToolInvocationStore['getInvocation']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.getInvocation(...captured), false);
      },
      getInvocationByIdempotencyKey: async (
        ...args: Parameters<AgentToolInvocationStore['getInvocationByIdempotencyKey']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.invocations.getInvocationByIdempotencyKey(...captured),
          false,
        );
      },
      updateInvocationStatus: async (
        ...args: Parameters<AgentToolInvocationStore['updateInvocationStatus']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.updateInvocationStatus(...captured), true);
      },
      listInvocationsForTurn: async (
        ...args: Parameters<AgentToolInvocationStore['listInvocationsForTurn']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.listInvocationsForTurn(...captured), false);
      },
      claimInvocationRun: async (
        ...args: Parameters<AgentToolInvocationStore['claimInvocationRun']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.claimInvocationRun(...captured), true);
      },
      settleInvocationRun: async (
        ...args: Parameters<AgentToolInvocationStore['settleInvocationRun']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.settleInvocationRun(...captured), true);
      },
      settleInvocationPending: async (
        ...args: Parameters<AgentToolInvocationStore['settleInvocationPending']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.settleInvocationPending(...captured), true);
      },
      reconcileAbandonedRun: async (
        ...args: Parameters<AgentToolInvocationStore['reconcileAbandonedRun']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.invocations.reconcileAbandonedRun(...captured), true);
      },
    };
    const approvals: AgentApprovalStore = {
      createPendingApproval: async (
        ...args: Parameters<AgentApprovalStore['createPendingApproval']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.createPendingApproval(...captured), true);
      },
      getApproval: async (...args: Parameters<AgentApprovalStore['getApproval']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.getApproval(...captured), false);
      },
      listOpenApprovals: async (...args: Parameters<AgentApprovalStore['listOpenApprovals']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.listOpenApprovals(...captured), false);
      },
      listApprovalsForInvocation: async (
        ...args: Parameters<AgentApprovalStore['listApprovalsForInvocation']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.listApprovalsForInvocation(...captured), false);
      },
      decideApproval: async (...args: Parameters<AgentApprovalStore['decideApproval']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.decideApproval(...captured), true);
      },
      expireApproval: async (...args: Parameters<AgentApprovalStore['expireApproval']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.approvals.expireApproval(...captured), true);
      },
    };
    const streamLedger: AgentStreamLedgerStore = {
      appendEvent: async (...args: Parameters<AgentStreamLedgerStore['appendEvent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.streamLedger.appendEvent(...captured), true);
      },
      latestSeq: async (...args: Parameters<AgentStreamLedgerStore['latestSeq']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.streamLedger.latestSeq(...captured), false);
      },
      listEventsFrom: async (...args: Parameters<AgentStreamLedgerStore['listEventsFrom']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.streamLedger.listEventsFrom(...captured), false);
      },
      listStreamIds: async (...args: Parameters<AgentStreamLedgerStore['listStreamIds']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.streamLedger.listStreamIds(...captured), false);
      },
    };
    const commandIdempotency: CommandIdempotencyStore = {
      claimReceipt: async (...args: Parameters<CommandIdempotencyStore['claimReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.claimReceipt(...captured), true);
      },
      getReceipt: async (...args: Parameters<CommandIdempotencyStore['getReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.getReceipt(...captured), false);
      },
      findReceiptByActorKey: async (
        ...args: Parameters<CommandIdempotencyStore['findReceiptByActorKey']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandIdempotency.findReceiptByActorKey(...captured),
          false,
        );
      },
      completeReceipt: async (...args: Parameters<CommandIdempotencyStore['completeReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.completeReceipt(...captured), true);
      },
      failReceipt: async (...args: Parameters<CommandIdempotencyStore['failReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.failReceipt(...captured), true);
      },
      releaseReceipt: async (...args: Parameters<CommandIdempotencyStore['releaseReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.releaseReceipt(...captured), true);
      },
      takeOverExpiredLease: async (
        ...args: Parameters<CommandIdempotencyStore['takeOverExpiredLease']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandIdempotency.takeOverExpiredLease(...captured), true);
      },
    };
    const commandConfirmationReceipts: CommandConfirmationReceiptStore = {
      createReceipt: async (
        ...args: Parameters<CommandConfirmationReceiptStore['createReceipt']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.createReceipt(...captured),
          true,
        );
      },
      getReceipt: async (...args: Parameters<CommandConfirmationReceiptStore['getReceipt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.commandConfirmationReceipts.getReceipt(...captured), false);
      },
      listReceiptsByPrepare: async (
        ...args: Parameters<CommandConfirmationReceiptStore['listReceiptsByPrepare']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.listReceiptsByPrepare(...captured),
          false,
        );
      },
      listReceiptsByActorCommand: async (
        ...args: Parameters<CommandConfirmationReceiptStore['listReceiptsByActorCommand']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.listReceiptsByActorCommand(...captured),
          false,
        );
      },
      startConsumption: async (
        ...args: Parameters<CommandConfirmationReceiptStore['startConsumption']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.startConsumption(...captured),
          true,
        );
      },
      takeOverExpiredConsumptionLease: async (
        ...args: Parameters<CommandConfirmationReceiptStore['takeOverExpiredConsumptionLease']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.takeOverExpiredConsumptionLease(...captured),
          true,
        );
      },
      settleConsumption: async (
        ...args: Parameters<CommandConfirmationReceiptStore['settleConsumption']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.settleConsumption(...captured),
          true,
        );
      },
      releaseConsumption: async (
        ...args: Parameters<CommandConfirmationReceiptStore['releaseConsumption']>
      ) => {
        const captured = captureArguments(args);
        return execute(
          (ports) => ports.commandConfirmationReceipts.releaseConsumption(...captured),
          true,
        );
      },
    };
    const catalog: ActivationCatalog = {
      publish: async (...args: Parameters<ActivationCatalog['publish']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.publish(...captured), true);
      },
      get: async (...args: Parameters<ActivationCatalog['get']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.get(...captured), false);
      },
      list: async (...args: Parameters<ActivationCatalog['list']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.list(...captured), false);
      },
      select: async (...args: Parameters<ActivationCatalog['select']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.select(...captured), true);
      },
      getSelection: async (...args: Parameters<ActivationCatalog['getSelection']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.getSelection(...captured), false);
      },
      getSelected: async (...args: Parameters<ActivationCatalog['getSelected']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.getSelected(...captured), false);
      },
      publishAndSelect: async (...args: Parameters<ActivationCatalog['publishAndSelect']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.catalog.publishAndSelect(...captured), true);
      },
    };
    const execution: ExecutionStore = {
      createRun: async (...args: Parameters<ExecutionStore['createRun']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.execution.createRun(...captured), true);
      },
      commitTransition: async (...args: Parameters<ExecutionStore['commitTransition']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.execution.commitTransition(...captured), true);
      },
      getRun: async (...args: Parameters<ExecutionStore['getRun']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.execution.getRun(...captured), false);
      },
      listRuns: async (...args: Parameters<ExecutionStore['listRuns']>) => {
        const captured = captureArguments(args);
        return execute(async (ports) => {
          const runs = await ports.execution.listRuns(...captured);
          const limit = captured[0]?.limit;
          if (limit !== undefined && !Number.isFinite(limit))
            throw new HostedCoordinationError('HOSTED_INVALID_INPUT');
          return limit === undefined ? runs : runs.slice(0, Math.max(0, Math.floor(limit)));
        }, false);
      },
      listEvents: async (...args: Parameters<ExecutionStore['listEvents']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.execution.listEvents(...captured), false);
      },
      recoverInterruptedRuns: async (
        ...args: Parameters<ExecutionStore['recoverInterruptedRuns']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.execution.recoverInterruptedRuns(...captured), true);
      },
    };
    const orchestration: OrchestrationStore = {
      createOrchestrationRun: async (
        ...args: Parameters<OrchestrationStore['createOrchestrationRun']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.createOrchestrationRun(...captured), true);
      },
      getOrchestrationRun: async (
        ...args: Parameters<OrchestrationStore['getOrchestrationRun']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.getOrchestrationRun(...captured), false);
      },
      listOrchestrationRuns: async (
        ...args: Parameters<OrchestrationStore['listOrchestrationRuns']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.listOrchestrationRuns(...captured), false);
      },
      getOrchestrationSnapshot: async (
        ...args: Parameters<OrchestrationStore['getOrchestrationSnapshot']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.getOrchestrationSnapshot(...captured), false);
      },
      claimReadyToken: async (command: ClaimReadyTokenCommand) => {
        const captured = captureClaimCommand(command);
        return execute((ports) => ports.orchestration.claimReadyToken(captured), true);
      },
      completeAttempt: async (...args: Parameters<OrchestrationStore['completeAttempt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.completeAttempt(...captured), true);
      },
      signalWait: async (...args: Parameters<OrchestrationStore['signalWait']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.signalWait(...captured), true);
      },
      claimDueTimers: async (...args: Parameters<OrchestrationStore['claimDueTimers']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.claimDueTimers(...captured), true);
      },
      resolveDueTimer: async (...args: Parameters<OrchestrationStore['resolveDueTimer']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.resolveDueTimer(...captured), true);
      },
      requestCancellation: async (
        ...args: Parameters<OrchestrationStore['requestCancellation']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.requestCancellation(...captured), true);
      },
      applyCancellation: async (...args: Parameters<OrchestrationStore['applyCancellation']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.applyCancellation(...captured), true);
      },
      findRecoverableClaims: async (
        ...args: Parameters<OrchestrationStore['findRecoverableClaims']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.findRecoverableClaims(...captured), false);
      },
      recoverAttempt: async (...args: Parameters<OrchestrationStore['recoverAttempt']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.recoverAttempt(...captured), true);
      },
      resolveBlocked: async (...args: Parameters<OrchestrationStore['resolveBlocked']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.resolveBlocked(...captured), true);
      },
      listWaits: async (...args: Parameters<OrchestrationStore['listWaits']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.listWaits(...captured), false);
      },
      listSignalReceipts: async (...args: Parameters<OrchestrationStore['listSignalReceipts']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.listSignalReceipts(...captured), false);
      },
      listOrchestrationEvents: async (
        ...args: Parameters<OrchestrationStore['listOrchestrationEvents']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.orchestration.listOrchestrationEvents(...captured), false);
      },
    };
    const governance: AgentGovernanceStore = {
      saveAgentActivation: async (
        ...args: Parameters<AgentGovernanceStore['saveAgentActivation']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.saveAgentActivation(...captured), true);
      },
      getAgentActivation: async (
        ...args: Parameters<AgentGovernanceStore['getAgentActivation']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.getAgentActivation(...captured), false);
      },
      recordDeletionIntent: async (
        ...args: Parameters<AgentGovernanceStore['recordDeletionIntent']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.recordDeletionIntent(...captured), true);
      },
      getDeletionIntent: async (...args: Parameters<AgentGovernanceStore['getDeletionIntent']>) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.getDeletionIntent(...captured), false);
      },
      listOpenDeletionIntents: async (
        ...args: Parameters<AgentGovernanceStore['listOpenDeletionIntents']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.listOpenDeletionIntents(...captured), false);
      },
      listDeletionIntents: async (
        ...args: Parameters<AgentGovernanceStore['listDeletionIntents']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.listDeletionIntents(...captured), false);
      },
      recordDeletionReceipt: async (
        ...args: Parameters<AgentGovernanceStore['recordDeletionReceipt']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.recordDeletionReceipt(...captured), true);
      },
      updateDeletionIntentState: async (
        ...args: Parameters<AgentGovernanceStore['updateDeletionIntentState']>
      ) => {
        const captured = captureArguments(args);
        return execute((ports) => ports.governance.updateDeletionIntentState(...captured), true);
      },
    };
    return {
      actors,
      control,
      turns,
      invocations,
      approvals,
      streamLedger,
      commandIdempotency,
      commandConfirmationReceipts,
      catalog,
      execution,
      orchestration,
      governance,
    };
  };
  return {
    ...createPorts(),
    coordination,
    forLease: (lease) => createPorts(Object.freeze({ ...lease })),
    close: () => db.close(),
    dispose: () => db.close(),
  };
}
