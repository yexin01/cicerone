import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ItineraryOpSchema } from '../../../shared/ops.ts';
import { ItinerarySchema, TripInputSchema } from '../../../shared/schemas.ts';
import { sanitizeSchema, toGeminiSchema, type JsonSchema } from './schema.ts';

const ALLOWED = new Set([
  'type',
  'title',
  'description',
  'format',
  'enum',
  'items',
  'prefixItems',
  'minItems',
  'maxItems',
  'minimum',
  'maximum',
  'anyOf',
  'properties',
  'additionalProperties',
  'required',
]);

/** Every keyword the API is not known to accept, with where it was found. */
function violations(node: unknown, path = '#'): string[] {
  if (typeof node !== 'object' || node === null) return [`${path}: not a schema`];
  return Object.entries(node).flatMap(([key, value]) => {
    const at = `${path}/${key}`;
    if (!ALLOWED.has(key)) return [at];
    if (key === 'type') return typeof value === 'string' ? [] : [`${at}: ${JSON.stringify(value)}`];
    if (key === 'format') return ['date', 'date-time', 'time'].includes(value as string) ? [] : [at];
    if (key === 'properties') {
      return Object.entries(value as object).flatMap(([name, child]) => violations(child, `${at}/${name}`));
    }
    if (key === 'anyOf' || key === 'prefixItems') {
      return (value as unknown[]).flatMap((child, i) => violations(child, `${at}/${i}`));
    }
    if (key === 'items' || (key === 'additionalProperties' && value !== false)) return violations(value, at);
    if (key === 'required') {
      const names = Object.keys((node as JsonSchema).properties ?? {});
      return (value as string[]).filter((name) => !names.includes(name)).map((name) => `${at}: ${name}`);
    }
    return [];
  });
}

const field = (schema: z.ZodType) =>
  (toGeminiSchema(z.object({ value: schema })).properties as Record<string, JsonSchema>).value;

describe('toGeminiSchema', () => {
  it.each<[string, z.ZodType, JsonSchema]>([
    [
      'min/max length',
      z.string().min(2).max(5),
      { type: 'string', description: 'At least 2 characters. At most 5 characters.' },
    ],
    ['non-empty', z.string().min(1), { type: 'string', description: 'Must not be empty.' }],
    [
      'pattern',
      z
        .string()
        .regex(/^\d{4}$/)
        .describe('Year'),
      { type: 'string', description: 'Year. Must match the regular expression ^\\d{4}$' },
    ],
    [
      'combined string checks (allOf)',
      z.string().startsWith('a').endsWith('b'),
      { type: 'string', description: 'Must match the regular expression ^a.* and .*b$' },
    ],
    ['email format', z.email(), { type: 'string' }],
    ['url format', z.url(), { type: 'string' }],
    ['uuid format', z.uuid(), { type: 'string' }],
    ['date format', z.iso.date(), { type: 'string', format: 'date' }],
    ['date-time format', z.iso.datetime(), { type: 'string', format: 'date-time' }],
    ['default', z.string().default('x'), { type: 'string' }],
    ['catch', z.string().catch('x'), { type: 'string' }],
    ['string literal (const)', z.literal('a'), { type: 'string', enum: ['a'] }],
    ['number literal (const)', z.literal(2), { type: 'integer', enum: [2] }],
    ['boolean literal (const)', z.literal(true), { type: 'boolean', description: 'Must be true.' }],
    ['null literal', z.null(), { type: 'null' }],
    [
      'literal with null',
      z.literal(['a', null]),
      { anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }] },
    ],
    ['mixed literals', z.literal(['a', 1]), { description: 'One of: "a", 1.' }],
    ['enum', z.enum(['one', 'two']), { type: 'string', enum: ['one', 'two'] }],
    ['safe-integer bounds of .int()', z.number().int(), { type: 'integer' }],
    ['real bounds', z.number().int().min(0).max(6), { type: 'integer', minimum: 0, maximum: 6 }],
    ['exclusive integer bounds', z.number().int().gt(0).lt(10), { type: 'integer', minimum: 1, maximum: 9 }],
    [
      'exclusive number bound',
      z.number().positive(),
      { type: 'number', minimum: 0, description: 'Must be greater than 0.' },
    ],
    ['multipleOf', z.number().multipleOf(5), { type: 'number' }],
    ['nullable', z.string().nullable(), { anyOf: [{ type: 'string' }, { type: 'null' }] }],
    [
      'nullable with a description',
      z.number().int().min(1).nullable().describe('n'),
      { description: 'n', anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }] },
    ],
    [
      'nullable enum',
      z.enum(['a']).nullable(),
      { anyOf: [{ type: 'string', enum: ['a'] }, { type: 'null' }] },
    ],
    [
      'primitive union',
      z.union([z.string(), z.number()]),
      { anyOf: [{ type: 'string' }, { type: 'number' }] },
    ],
    [
      'nested union',
      z.union([z.union([z.string(), z.boolean()]), z.object({ a: z.string() })]),
      {
        anyOf: [
          { type: 'string' },
          { type: 'boolean' },
          { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        ],
      },
    ],
    [
      'array limits',
      z.array(z.string()).min(1).max(3),
      { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 3 },
    ],
    ['readonly', z.array(z.string()).readonly(), { type: 'array', items: { type: 'string' } }],
    [
      'tuple',
      z.tuple([z.string(), z.number()]),
      { type: 'array', prefixItems: [{ type: 'string' }, { type: 'number' }], minItems: 2, maxItems: 2 },
    ],
    [
      'record',
      z.record(z.string(), z.number()),
      { type: 'object', additionalProperties: { type: 'number' } },
    ],
    [
      'record with enum keys',
      z.record(z.enum(['x', 'y']), z.number()),
      {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' } },
        required: ['x', 'y'],
        additionalProperties: false,
      },
    ],
    [
      'loose object',
      z.looseObject({ a: z.string() }),
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
    ],
    [
      'strict object',
      z.strictObject({ a: z.string() }),
      { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false },
    ],
    [
      'intersection',
      z.intersection(z.object({ p: z.string() }), z.object({ q: z.string() })),
      { type: 'object', properties: { p: { type: 'string' }, q: { type: 'string' } }, required: ['p', 'q'] },
    ],
    ['any', z.any(), {}],
    ['union with any', z.union([z.string(), z.unknown()]), {}],
    ['empty object', z.object({}), { type: 'object' }],
    ['transform (input side)', z.string().transform((s) => s.length), { type: 'string' }],
  ])('rewrites %s', (_name, schema, expected) => {
    expect(field(schema)).toEqual(expected);
  });

  it('turns discriminated unions (oneOf) into anyOf with single-value enums', () => {
    const schema = z.discriminatedUnion('op', [
      z.object({ op: z.literal('x'), value: z.string() }),
      z.object({ op: z.literal('y') }),
    ]);
    expect(field(schema)).toEqual({
      anyOf: [
        {
          type: 'object',
          properties: { op: { type: 'string', enum: ['x'] }, value: { type: 'string' } },
          required: ['op', 'value'],
        },
        { type: 'object', properties: { op: { type: 'string', enum: ['y'] } }, required: ['op'] },
      ],
    });
  });

  it('inlines shared definitions and unrolls recursion to a limited depth', () => {
    const Id = z.string().meta({ id: 'TestStopId', description: 'a stop id' });
    interface Node {
      name: string;
      children?: Node[];
    }
    const Node: z.ZodType<Node> = z.object({
      name: z.string(),
      get children() {
        return z.array(Node).optional();
      },
    });
    const out = toGeminiSchema(z.object({ first: Id, second: Id.optional(), tree: Node }));
    expect(JSON.stringify(out)).not.toMatch(/\$ref|\$defs/);
    expect(out.properties).toMatchObject({
      first: { type: 'string', description: 'a stop id' },
      second: { type: 'string', description: 'a stop id' },
    });
    const tree = JSON.stringify((out.properties as JsonSchema).tree);
    expect(tree.match(/"children"/g)).toHaveLength(2);
    expect(tree).toContain('"items":{"type":"object"}');
  });

  it('leaves out what nothing can satisfy, including from `required`', () => {
    expect(toGeminiSchema(z.object({ a: z.string(), b: z.never() }))).toEqual({
      type: 'object',
      properties: { a: { type: 'string' } },
      required: ['a'],
    });
    expect(sanitizeSchema({ type: 'array', items: false })).toEqual({ type: 'array' });
  });

  it('keeps property order and leaves defaulted fields optional', () => {
    const out = toGeminiSchema(z.object({ z: z.string(), a: z.string().default(''), m: z.number() }));
    expect(Object.keys(out.properties as object)).toEqual(['z', 'a', 'm']);
    expect(out.required).toEqual(['z', 'm']);
  });

  const Extraction = z.object({
    places: z
      .array(
        z.object({
          name: z.string().min(1).max(120),
          category: z.enum(['food', 'culture']).nullable(),
          confidence: z.number().min(0).max(1),
          website: z.url().nullish(),
          openFrom: z
            .string()
            .regex(/^\d{2}:\d{2}$/)
            .nullable(),
        }),
      )
      .max(20),
    language: z.literal('en'),
  });
  const Plan = z.object({
    days: z.array(
      z.object({
        date: z.iso.date(),
        stops: z.array(
          z.object({
            title: z.string(),
            minutes: z.number().int().positive(),
            tags: z.array(z.string()).default([]),
            move: z.union([z.object({ walk: z.number().int() }), z.object({ ride: z.string() })]).optional(),
          }),
        ),
      }),
    ),
    totals: z.record(z.enum(['food', 'tickets']), z.number().nonnegative()),
  });

  it.each<[string, z.ZodType]>([
    ['itinerary', ItinerarySchema],
    ['trip input', TripInputSchema],
    ['proposed operations', z.object({ ops: z.array(ItineraryOpSchema).min(1).max(40) })],
    ['place extraction', Extraction],
    ['nested plan', Plan],
  ])('produces only supported keywords for the %s schema', (_name, schema) => {
    const out = toGeminiSchema(schema);
    expect(violations(out)).toEqual([]);
    expect(out.type).toBe('object');
    // nothing is lost on the way: every declared property survives
    expect(Object.keys(out.properties as object)).toEqual(
      Object.keys((schema as z.ZodObject<z.ZodRawShape>).shape),
    );
  });

  it('keeps the shape of real contract schemas', () => {
    const itinerary = toGeminiSchema(ItinerarySchema) as { required: string[]; properties: JsonSchema };
    expect(itinerary.required).toEqual(['id', 'destination', 'days', 'logistics']);
    expect(itinerary.properties.schemaVersion).toMatchObject({ type: 'integer', enum: [2] });
    expect(JSON.stringify(itinerary)).toContain('"culture"');
  });
});
