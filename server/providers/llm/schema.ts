/**
 * Zod schema -> the subset of JSON Schema that the Gemini API accepts for `responseJsonSchema` and
 * `parametersJsonSchema`. Keywords outside that subset are rewritten or dropped. Zod still validates
 * every reply, so a dropped constraint costs at most a repair turn; where it helps the model, the
 * constraint is restated in the description.
 */
import { z } from 'zod';

export type JsonSchema = { [key: string]: unknown };

/** Supported: type, title, description, format, enum, items, prefixItems, minItems, maxItems,
 * minimum, maximum, anyOf, properties, additionalProperties, required. */
const STRING_FORMATS = new Set(['date', 'date-time', 'time']);
/** How often a recursive definition is unrolled before it becomes a bare `object`. */
const MAX_RECURSION = 2;
const MAX_HINT_PATTERN = 80;

const BY_TYPE: Record<string, readonly string[]> = {
  string: ['format', 'pattern', 'minLength', 'maxLength', 'enum'],
  number: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'enum'],
  integer: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'enum'],
  boolean: [],
  array: ['items', 'prefixItems', 'minItems', 'maxItems'],
  object: ['properties', 'required', 'additionalProperties', 'propertyNames'],
  null: [],
};

export function toGeminiSchema(schema: z.ZodType): JsonSchema {
  // `io: 'input'` describes what validation accepts: fields with a default stay optional
  return sanitizeSchema(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
}

export function sanitizeSchema(root: JsonSchema): JsonSchema {
  return walk(root, root, []) ?? {};
}

function isObject(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Title and description, which apply whatever else a node turns into. */
function annotations(node: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  if (typeof node.title === 'string') out.title = node.title;
  if (typeof node.description === 'string') out.description = node.description;
  return out;
}

function withHints(node: JsonSchema, hints: string[]): JsonSchema {
  if (hints.length === 0) return node;
  const description = typeof node.description === 'string' ? node.description.trim() : '';
  const lead = description && !/[.!?]$/.test(description) ? `${description}.` : description;
  return { ...node, description: [lead, ...hints].filter(Boolean).join(' ') };
}

function pointer(root: JsonSchema, ref: string): unknown {
  return ref
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .reduce<unknown>(
      (at, key) => (isObject(at) ? at[key.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined),
      root,
    );
}

/** `allOf` only comes from intersections, so combining the branches keeps their meaning. */
function mergeAllOf(node: JsonSchema, root: JsonSchema): JsonSchema {
  const { allOf, ...rest } = node;
  const merged: JsonSchema = { ...rest };
  for (const raw of allOf as unknown[]) {
    if (!isObject(raw)) continue;
    let branch = typeof raw.$ref === 'string' ? pointer(root, raw.$ref) : raw;
    if (!isObject(branch)) continue;
    if (Array.isArray(branch.allOf)) branch = mergeAllOf(branch, root);
    for (const [key, value] of Object.entries(branch as JsonSchema)) {
      if (key === 'properties' && isObject(value)) {
        merged.properties = { ...(merged.properties as JsonSchema | undefined), ...value };
      } else if (key === 'required' && Array.isArray(value)) {
        const before = (merged.required as unknown[] | undefined) ?? [];
        merged.required = [...new Set([...before, ...(value as unknown[])])];
      } else if (key === 'pattern' && typeof merged.pattern === 'string') {
        merged.pattern = `${merged.pattern} and ${String(value)}`;
      } else {
        merged[key] ??= value;
      }
    }
  }
  return merged;
}

/** `type: ['string', 'null']` (what zod emits for `.nullable()`) becomes `anyOf`. */
function splitTypes(node: JsonSchema, types: unknown[]): JsonSchema {
  const branches = types.map((type) => {
    const branch: JsonSchema = { type };
    for (const key of BY_TYPE[String(type)] ?? []) {
      if (key in node) branch[key] = node[key];
    }
    return branch;
  });
  return { ...annotations(node), anyOf: branches };
}

/** Returns `undefined` for a schema nothing can satisfy (`z.never()`), so parents can leave it out. */
function walk(input: unknown, root: JsonSchema, seen: readonly string[]): JsonSchema | undefined {
  if (input === false) return undefined;
  if (!isObject(input)) return {};
  if (isObject(input.not) && Object.keys(input.not).length === 0) return undefined;

  if (typeof input.$ref === 'string') {
    const ref = input.$ref;
    const target = pointer(root, ref);
    if (seen.filter((r) => r === ref).length >= MAX_RECURSION) {
      const type = isObject(target) && typeof target.type === 'string' ? target.type : 'object';
      return { type, ...annotations(input) };
    }
    const resolved = walk(target, root, [...seen, ref]);
    return resolved && { ...resolved, ...annotations(input) };
  }

  let node = Array.isArray(input.allOf) ? mergeAllOf(input, root) : input;
  if (Array.isArray(node.type)) {
    node = node.type.length === 1 ? { ...node, type: node.type[0] as unknown } : splitTypes(node, node.type);
  }

  const union = node.anyOf ?? node.oneOf;
  if (Array.isArray(union)) return walkUnion(node, union, root, seen);
  if ('const' in node) return walkConst(node, root, seen);
  if (Array.isArray(node.enum)) return walkEnum(node, node.enum);

  const out: JsonSchema = {};
  const hints: string[] = [];
  if (typeof node.type === 'string') out.type = node.type;
  Object.assign(out, annotations(node));

  if (typeof node.format === 'string' && STRING_FORMATS.has(node.format)) out.format = node.format;
  stringHints(node, hints);
  numberBounds(node, out, hints);
  objectKeys(node, out, root, seen);
  arrayKeys(node, out, root, seen);
  return withHints(out, hints);
}

function walkUnion(
  node: JsonSchema,
  union: unknown[],
  root: JsonSchema,
  seen: readonly string[],
): JsonSchema | undefined {
  const branches: JsonSchema[] = [];
  for (const raw of union) {
    const branch = walk(raw, root, seen);
    if (!branch) continue;
    if (Object.keys(branch).length === 0) return annotations(node);
    if (Array.isArray(branch.anyOf) && Object.keys(branch).length === 1) {
      branches.push(...(branch.anyOf as JsonSchema[]));
    } else {
      branches.push(branch);
    }
  }
  const [only] = branches;
  if (!only) return undefined;
  if (branches.length === 1) return { ...only, ...annotations(node) };
  return { ...annotations(node), anyOf: branches };
}

function walkConst(node: JsonSchema, root: JsonSchema, seen: readonly string[]): JsonSchema | undefined {
  const { const: value, ...rest } = node;
  if (value === null) return { type: 'null', ...annotations(node) };
  if (typeof value === 'string' || typeof value === 'number') {
    return walk({ ...rest, enum: [value] }, root, seen);
  }
  if (typeof value === 'boolean') {
    return withHints({ type: 'boolean', ...annotations(node) }, [`Must be ${String(value)}.`]);
  }
  return annotations(node);
}

function walkEnum(node: JsonSchema, values: unknown[]): JsonSchema {
  const options = values.filter((v) => v !== null);
  const nullable = options.length < values.length;
  if (options.length === 0) return { type: 'null', ...annotations(node) };

  let out: JsonSchema = {};
  let hints: string[] = [];
  if (options.every((v) => typeof v === 'string')) {
    out = { type: 'string', enum: options };
  } else if (options.every((v) => typeof v === 'number')) {
    out = { type: options.every((v) => Number.isInteger(v)) ? 'integer' : 'number', enum: options };
  } else {
    hints = [`One of: ${options.map((v) => JSON.stringify(v)).join(', ')}.`];
  }
  if (!nullable) return withHints({ ...out, ...annotations(node) }, hints);
  return withHints({ ...annotations(node), anyOf: [out, { type: 'null' }] }, hints);
}

function stringHints(node: JsonSchema, hints: string[]): void {
  const { minLength, maxLength, pattern, format } = node;
  if (typeof minLength === 'number' && minLength > 0) {
    hints.push(minLength === 1 ? 'Must not be empty.' : `At least ${minLength} characters.`);
  }
  if (typeof maxLength === 'number') hints.push(`At most ${maxLength} characters.`);
  // date and date-time already say it through `format`, and their patterns are very long
  const stated = STRING_FORMATS.has(String(format));
  if (typeof pattern === 'string' && pattern.length <= MAX_HINT_PATTERN && !stated) {
    hints.push(`Must match the regular expression ${pattern}`);
  }
}

function numberBounds(node: JsonSchema, out: JsonSchema, hints: string[]): void {
  const integer = node.type === 'integer';
  // `.int()` adds the safe-integer range, which says nothing and may be rejected
  const bound = (value: unknown) =>
    typeof value === 'number' && Math.abs(value) < Number.MAX_SAFE_INTEGER ? value : undefined;
  let minimum = bound(node.minimum);
  let maximum = bound(node.maximum);
  const above = bound(node.exclusiveMinimum);
  const below = bound(node.exclusiveMaximum);
  if (above !== undefined) {
    minimum = integer ? Math.floor(above) + 1 : above;
    if (!integer) hints.push(`Must be greater than ${above}.`);
  }
  if (below !== undefined) {
    maximum = integer ? Math.ceil(below) - 1 : below;
    if (!integer) hints.push(`Must be less than ${below}.`);
  }
  if (minimum !== undefined) out.minimum = minimum;
  if (maximum !== undefined) out.maximum = maximum;
}

function objectKeys(node: JsonSchema, out: JsonSchema, root: JsonSchema, seen: readonly string[]): void {
  let properties = isObject(node.properties) ? node.properties : undefined;
  let additional = node.additionalProperties;

  // `z.record(z.enum(..), ..)`: required keys without `properties` would be rejected
  const names = isObject(node.propertyNames) ? node.propertyNames.enum : undefined;
  if (!properties && Array.isArray(names) && isObject(additional)) {
    const value = additional;
    properties = Object.fromEntries(names.map((name) => [String(name), value]));
    additional = false;
  }

  if (properties) {
    const entries = Object.entries(properties).flatMap(([name, value]) => {
      const child = walk(value, root, seen);
      return child ? [[name, child] as const] : [];
    });
    if (entries.length > 0) {
      out.properties = Object.fromEntries(entries);
      const kept = new Set(entries.map(([name]) => name));
      const required = Array.isArray(node.required)
        ? node.required.filter((name) => typeof name === 'string' && kept.has(name))
        : [];
      if (required.length > 0) out.required = required;
    }
  }

  if (additional === false) {
    out.additionalProperties = false;
  } else if (isObject(additional) && Object.keys(additional).length > 0) {
    const child = walk(additional, root, seen);
    if (child) out.additionalProperties = child;
  }
}

function arrayKeys(node: JsonSchema, out: JsonSchema, root: JsonSchema, seen: readonly string[]): void {
  const tuple = Array.isArray(node.prefixItems)
    ? node.prefixItems
    : Array.isArray(node.items)
      ? node.items
      : undefined;
  if (tuple) out.prefixItems = tuple.map((item) => walk(item, root, seen) ?? {});
  if (isObject(node.items)) {
    const items = walk(node.items, root, seen);
    if (items) out.items = items;
  }
  if (typeof node.minItems === 'number') out.minItems = node.minItems;
  if (typeof node.maxItems === 'number') out.maxItems = node.maxItems;
}
