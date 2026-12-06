import { defineContract } from '@victframework/sdk';
function shape(id, fieldNames, parse) {
  return defineContract({
    id,
    revision: '1',
    expected: 'Calibration station ' + id,
    parse(input) {
      const valid =
        input &&
        Object.getPrototypeOf(input) === Object.prototype &&
        Object.keys(input).length === fieldNames.length &&
        fieldNames.every((key) => Object.hasOwn(input, key)) &&
        typeof input.observation === 'string' &&
        input.observation.trim().length > 0 &&
        input.observation.length <= 90;
      const value = valid && parse(input);
      return value
        ? { ok: true, value }
        : {
            ok: false,
            issues: [
              { code: 'invalid_type', path: '(root)', message: 'Invalid calibration observation.' },
            ],
          };
    },
  });
}
export const input = shape('calibration.input', ['observation'], ({ observation }) => ({
  observation: observation.trim(),
}));
export const row = shape('calibration.row', ['id', 'observation'], ({ id, observation }) =>
  id === 'optics-bench' ? { id, observation } : undefined,
);
export const contracts = [input, row];
export const nativeOptions = { contracts: contracts.map(({ id, revision }) => ({ id, revision })) };
