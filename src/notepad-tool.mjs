const number = { type: 'number', minimum: 0, maximum: 1000 };
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const sketchProperties = {
  expectedRevision: { type: 'integer', minimum: 0 },
  title: { type: 'string', maxLength: 100 }, mode: { type: 'string', enum: ['append', 'replace'] },
  removeIDs: { type: 'array', items: { type: 'string' }, maxItems: 32 },
  elements: { type: 'array', maxItems: 16, items: object({
    id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,40}$' },
    kind: { type: 'string', enum: ['label', 'rectangle', 'ellipse', 'arrow', 'stroke'] },
    x: number, y: number, width: number, height: number,
    text: { type: 'string', maxLength: 100 }, color: { type: 'string', enum: ['ink', 'mint', 'red', 'blue'] },
    fromID: { type: 'string', maxLength: 40 }, toID: { type: 'string', maxLength: 40 },
    points: { type: 'array', maxItems: 48, items: object({ x: number, y: number }) }
  }) }
};
