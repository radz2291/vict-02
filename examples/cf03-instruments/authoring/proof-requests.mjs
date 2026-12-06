export const routedBriefs = [
  {
    name: 'Festival Press Desk',
    key: 'press',
    route: 'press-kits',
    title: 'Press Kits',
    caption: 'Find this season’s approved editorial kits.',
    field: 'Kit title',
    row: 'Opening night press pack',
  },
  {
    name: 'Field Repairs',
    key: 'repairs',
    route: 'field-checks',
    title: 'Field Checks',
    caption: 'Browse currently verified checks for the next crew.',
    field: 'Check title',
    row: 'North intake pressure check',
  },
];

export function playbookRequest(brief) {
  return {
    schema: 'vict.application.playbook-request@1',
    playbookId: 'routed-workspace',
    playbookVersion: '1',
    parameters: {
      name: brief.name,
      appId: 'app.' + brief.key,
      revision: '1',
      pages: [
        {
          id: 'home',
          path: '/',
          title: brief.name,
          regions: [
            { name: 'main', blocks: [{ id: 'welcome', kind: 'text', content: brief.caption }] },
          ],
        },
        {
          id: brief.route,
          path: '/' + brief.route,
          title: brief.title,
          regions: [
            {
              name: 'main',
              blocks: [
                {
                  id: 'register',
                  kind: 'register',
                  caption: brief.caption,
                  titleLabel: brief.field,
                },
              ],
            },
          ],
        },
      ],
    },
  };
}
