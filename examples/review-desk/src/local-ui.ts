import { createServer, type IncomingMessage } from 'node:http';
import type { ApplicationPlan } from '@victframework/application';
import { createComponentRegistry } from '@victframework/application/renderer';

type Row = Readonly<Record<string, unknown>>;
type Reply = Readonly<{ outcome: string; message: string }>;

const escape = (value: unknown) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? '',
  );
const display = (value: unknown) =>
  value === 'in_review' ? 'In Review' : value === 'approved' ? 'Approved' : value;

export interface MountedReviewBoard {
  readonly plan: ApplicationPlan;
  readonly activationVersion: string;
  readonly rows: (resourceId: string) => readonly Row[];
  readonly execute: (actionId: string, trustedActorId: string, fields: Row) => Promise<Reply>;
}

function routeFor(plan: ApplicationPlan, path: string) {
  return plan.routes.find((entry) => entry.route.path === path && entry.screen !== null);
}

/**
 * Small server-side renderer for the native view/form/text subset. The
 * compiled plan supplies route, views, fields, action bindings and labels.
 * No graph, capability selection, permissions or data writes occur here.
 */
export const deskRenderer = Object.freeze({
  id: 'renderer.native-form-proof',
  revision: '1',
  components: createComponentRegistry('registry.review-desk', '1'),
  render(host: MountedReviewBoard, path: string, reply?: Reply) {
    const plan = host.plan;
    const screen = routeFor(plan, path)?.screen;
    if (!screen) return undefined;
    const nav = plan.routes
      .filter((entry) => entry.route.nav)
      .map(
        ({ route }) =>
          '<a href="' +
          escape(route.path) +
          '"' +
          (route.path === path ? ' aria-current="page"' : '') +
          '>' +
          escape(route.nav?.label) +
          '</a>',
      )
      .join('');
    const surfaces = (screen.layout ?? []).flatMap((region) => region.surfaces);
    const body = surfaces
      .map((surface) => {
        if (surface.role === 'text') return '<p>' + escape(surface.content) + '</p>';
        if (surface.role === 'view') {
          const view = plan.views[surface.viewId];
          if (!view) throw Error('INVALID_VIEW_BINDING');
          const rows = host.rows(view.resourceId);
          if (!rows.length) return '<p class="empty">Nothing to show yet.</p>';
          const columns = view.fields ?? [];
          return (
            '<table><thead><tr>' +
            columns
              .map(
                (field) =>
                  '<th scope="col">' +
                  escape(
                    plan.resources[view.resourceId]?.fields.find((f) => f.name === field)?.label ??
                      field,
                  ) +
                  '</th>',
              )
              .join('') +
            '</tr></thead><tbody>' +
            rows
              .map(
                (row) =>
                  '<tr>' +
                  columns.map((field) => '<td>' + escape(display(row[field])) + '</td>').join('') +
                  '</tr>',
              )
              .join('') +
            '</tbody></table>'
          );
        }
        if (surface.role === 'form') {
          const form = plan.forms[surface.formId];
          const action = form && plan.actions[form.submitActionId];
          if (!form || !action || action.kind !== 'capability') throw Error('INVALID_FORM_BINDING');
          const trigger = surfaces.find(
            (candidate) =>
              candidate.role === 'action' && candidate.actionId === form.submitActionId,
          );
          if (!trigger || trigger.role !== 'action') throw Error('MISSING_ACTION_SURFACE');
          const identityField = plan.resources[form.resourceId]?.identity.key;
          return host
            .rows(form.resourceId)
            .map(
              (current) =>
                '<form method="post" action="' +
                escape(path) +
                '" data-record-id="' +
                escape(identityField ? current[identityField] : '') +
                '"><input type="hidden" name="_form" value="' +
                escape(form.formId) +
                '">' +
                form.fields
                  .map(
                    (f) =>
                      '<label>' +
                      escape(f.label) +
                      '<input readonly name="' +
                      escape(f.name) +
                      '" value="' +
                      escape(current[f.name]) +
                      '"></label>',
                  )
                  .join('') +
                '<button type="submit">' +
                escape(trigger.label) +
                '</button></form>',
            )
            .join('');
        }
        if (
          surface.role === 'action' &&
          surfaces.some(
            (candidate) =>
              candidate.role === 'form' &&
              plan.forms[candidate.formId]?.submitActionId === surface.actionId,
          )
        )
          return ''; // Rendered inside its declared form.
        throw Error('UNSUPPORTED_NATIVE_SURFACE');
      })
      .join('');
    const result = reply
      ? '<p class="receipt" role="' +
        (reply.outcome === 'approved' ? 'status' : 'alert') +
        '" data-outcome="' +
        escape(reply.outcome) +
        '">' +
        escape(reply.message) +
        '</p>'
      : '';
    return (
      '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
      escape(screen.title) +
      '</title>' +
      '<style>body{font:16px/1.5 system-ui,sans-serif;color:#252827;background:#f4f5f2;margin:0}' +
      'header,main{max-width:52rem;margin:auto;padding:1.25rem 1.5rem}header{display:flex;gap:1.4rem;align-items:center}' +
      'nav{display:flex;gap:1rem}a{color:#22473d}a[aria-current]{font-weight:700}' +
      'main{background:white;border:1px solid #dedfd9;border-radius:12px;box-sizing:border-box;width:calc(100% - 2rem)}' +
      'h1{margin-top:0}table{width:100%;border-collapse:collapse;margin:1rem 0}th,td{text-align:left;padding:.6rem;border-bottom:1px solid #dedfd9}' +
      'form{display:flex;align-items:end;gap:1rem;flex-wrap:wrap}label{display:grid;gap:.25rem}' +
      'input,button{font:inherit;padding:.55rem;border-radius:5px;border:1px solid #adb3ac}input{max-width:11rem}' +
      'button{color:white;background:#244b40;cursor:pointer}button:focus-visible,a:focus-visible{outline:3px solid #20847a;outline-offset:3px}' +
      '.receipt{background:#eff4ee;padding:.75rem}.receipt[role=alert]{background:#faf0e5}</style></head>' +
      '<body><header><strong>Review Desk</strong><nav aria-label="Main">' +
      nav +
      '</nav></header>' +
      '<main><h1>' +
      escape(screen.title) +
      '</h1>' +
      result +
      body +
      '</main></body></html>'
    );
  },
});

async function formBody(req: IncomingMessage): Promise<URLSearchParams> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded')
    throw Error('FORMAT');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > 4096) throw Error('LIMIT');
    chunks.push(bytes);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Disposable, loopback-only test UI. The fixture binds a trusted session
 * actor at listener construction, never from a URL, form value or header.
 * This tests the actual action boundary without exposing a public sign-in.
 */
export async function listenReviewDesk(
  current: () => MountedReviewBoard | undefined,
  trustedActorId: string,
) {
  const server = createServer(async (req, res) => {
    const host = current();
    const respond = (status: number, text: string, contentType = 'text/html; charset=utf-8') => {
      res.writeHead(status, {
        'content-type': contentType,
        'cache-control': 'no-store',
        ...(host ? { 'x-review-desk-activation': host.activationVersion } : {}),
      });
      res.end(text);
    };
    try {
      if (!host) {
        respond(503, 'No release is mounted.');
        return;
      }
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const screen = routeFor(host.plan, path)?.screen;
      if (!screen) {
        respond(404, 'Not found.');
        return;
      }
      if (req.method === 'GET') {
        respond(200, deskRenderer.render(host, path) ?? '');
        return;
      }
      if (req.method !== 'POST') {
        respond(405, 'Method not allowed.');
        return;
      }
      let body: URLSearchParams;
      try {
        body = await formBody(req);
      } catch {
        respond(400, 'Invalid form.');
        return;
      }
      const formId = body.get('_form') ?? '';
      const form = Object.hasOwn(host.plan.forms, formId) ? host.plan.forms[formId] : undefined;
      if (
        body.getAll('_form').length !== 1 ||
        !form ||
        !(screen.layout ?? []).some((region) =>
          region.surfaces.some((surface) => surface.role === 'form' && surface.formId === formId),
        )
      ) {
        respond(400, 'Invalid form.');
        return;
      }
      const expected = new Set(['_form', ...form.fields.map((field) => field.name)]);
      if (
        [...body.keys()].some((name) => !expected.has(name)) ||
        form.fields.some((field) => body.getAll(field.name).length !== 1)
      ) {
        respond(400, 'Invalid form.');
        return;
      }
      const fields = Object.fromEntries(
        form.fields.map((field) => [field.name, body.get(field.name)]),
      );
      const reply = await host.execute(form.submitActionId, trustedActorId, fields);
      respond(200, deskRenderer.render(host, path, reply) ?? '');
    } catch {
      respond(500, 'The action could not be completed.');
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    server.close();
    throw Error('LOOPBACK_REQUIRED');
  }
  return {
    url: 'http://127.0.0.1:' + address.port,
    async close() {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}
