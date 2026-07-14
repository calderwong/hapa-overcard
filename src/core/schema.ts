export type JSONPrimitive = string | number | boolean | null;
export type JSONValue = JSONPrimitive | JSONValue[] | { [key: string]: JSONValue };

export type StringSpec = {
  kind: 'string';
  minLength?: number;
  pattern?: string;
  format?: 'date-time' | 'uri';
};
export type NumberSpec = { kind: 'number'; integer?: boolean; minimum?: number };
export type BooleanSpec = { kind: 'boolean' };
export type LiteralSpec<T extends JSONPrimitive> = { kind: 'literal'; value: T };
export type EnumSpec<T extends readonly JSONPrimitive[]> = { kind: 'enum'; values: T };
export type ArraySpec<T extends SchemaSpec> = { kind: 'array'; item: T; minItems?: number };
export type RecordSpec<T extends SchemaSpec> = { kind: 'record'; value: T };
export type UnionSpec<T extends readonly SchemaSpec[]> = { kind: 'union'; options: T };
export type JsonSpec = { kind: 'json' };
export type OptionalSpec<T extends SchemaSpec> = { kind: 'optional'; inner: T };
export interface ObjectShape {
  [key: string]: SchemaSpec | OptionalSpec<SchemaSpec>;
}
export type ObjectSpec<T extends ObjectShape> = {
  kind: 'object';
  properties: T;
  allowUnknown: boolean;
};

export type SchemaSpec =
  | StringSpec
  | NumberSpec
  | BooleanSpec
  | LiteralSpec<JSONPrimitive>
  | EnumSpec<readonly JSONPrimitive[]>
  | ArraySpec<any>
  | RecordSpec<any>
  | UnionSpec<any>
  | JsonSpec
  | ObjectSpec<any>;

type OptionalKeys<T extends ObjectShape> = {
  [K in keyof T]: T[K] extends OptionalSpec<SchemaSpec> ? K : never;
}[keyof T];
type RequiredKeys<T extends ObjectShape> = Exclude<keyof T, OptionalKeys<T>>;
type InnerSpec<T> = T extends OptionalSpec<infer U> ? U : T;
type InferObject<T extends ObjectShape> = {
  [K in RequiredKeys<T>]: Infer<InnerSpec<T[K]>>;
} & {
  [K in OptionalKeys<T>]?: Infer<InnerSpec<T[K]>>;
};

export type Infer<T> =
  T extends StringSpec ? string
    : T extends NumberSpec ? number
      : T extends BooleanSpec ? boolean
        : T extends LiteralSpec<infer U> ? U
          : T extends EnumSpec<infer U> ? U[number]
            : T extends ArraySpec<infer U> ? Infer<U>[]
              : T extends RecordSpec<infer U> ? Record<string, Infer<U>>
                : T extends UnionSpec<infer U> ? Infer<U[number]>
                  : T extends JsonSpec ? JSONValue
                    : T extends ObjectSpec<infer U> ? InferObject<U>
                      : never;

export const string = (options: Omit<StringSpec, 'kind'> = {}): StringSpec => ({ kind: 'string', ...options });
export const number = (options: Omit<NumberSpec, 'kind' | 'integer'> = {}): NumberSpec => ({ kind: 'number', ...options });
export const integer = (options: Omit<NumberSpec, 'kind' | 'integer'> = {}): NumberSpec => ({ kind: 'number', integer: true, ...options });
export const boolean = (): BooleanSpec => ({ kind: 'boolean' });
export const literal = <const T extends JSONPrimitive>(value: T): LiteralSpec<T> => ({ kind: 'literal', value });
export const enumeration = <const T extends readonly JSONPrimitive[]>(...values: T): EnumSpec<T> => ({ kind: 'enum', values });
export const array = <const T extends SchemaSpec>(item: T, options: Omit<ArraySpec<T>, 'kind' | 'item'> = {}): ArraySpec<T> => ({ kind: 'array', item, ...options });
export const record = <const T extends SchemaSpec>(value: T): RecordSpec<T> => ({ kind: 'record', value });
export const union = <const T extends readonly SchemaSpec[]>(...options: T): UnionSpec<T> => ({ kind: 'union', options });
export const json = (): JsonSpec => ({ kind: 'json' });
export const optional = <const T extends SchemaSpec>(inner: T): OptionalSpec<T> => ({ kind: 'optional', inner });
export const object = <const T extends ObjectShape>(properties: T, options: { allowUnknown?: boolean } = {}): ObjectSpec<T> => ({
  kind: 'object',
  properties,
  allowUnknown: options.allowUnknown ?? true,
});

export type ValidationIssue = {
  path: string;
  code: string;
  message: string;
};

export type ValidationResult<T> =
  | { ok: true; value: T; issues: [] }
  | { ok: false; issues: ValidationIssue[] };

export function validate<T extends SchemaSpec>(spec: T, value: unknown): ValidationResult<Infer<T>> {
  const issues = validateAt(spec, value, '$', new Set());
  return issues.length ? { ok: false, issues } : { ok: true, value: value as Infer<T>, issues: [] };
}

function validateAt(spec: SchemaSpec | OptionalSpec<SchemaSpec>, value: unknown, path: string, seen: Set<object>): ValidationIssue[] {
  if (spec.kind === 'optional') return value === undefined ? [] : validateAt(spec.inner, value, path, seen);
  if (spec.kind === 'string') {
    if (typeof value !== 'string') return [issue(path, 'type', 'Expected a string.')];
    if (spec.minLength != null && value.length < spec.minLength) return [issue(path, 'minLength', `Expected at least ${spec.minLength} characters.`)];
    if (spec.pattern && !new RegExp(spec.pattern).test(value)) return [issue(path, 'pattern', `Value does not match ${spec.pattern}.`)];
    if (spec.format === 'date-time' && Number.isNaN(Date.parse(value))) return [issue(path, 'format', 'Expected an ISO date-time string.')];
    if (spec.format === 'uri') {
      try { new URL(value); } catch { return [issue(path, 'format', 'Expected a valid URI.')] }
    }
    return [];
  }
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return [issue(path, 'type', 'Expected a finite number.')];
    if (spec.integer && !Number.isSafeInteger(value)) return [issue(path, 'integer', 'Expected a safe integer.')];
    if (spec.minimum != null && value < spec.minimum) return [issue(path, 'minimum', `Expected a value greater than or equal to ${spec.minimum}.`)];
    return [];
  }
  if (spec.kind === 'boolean') return typeof value === 'boolean' ? [] : [issue(path, 'type', 'Expected a boolean.')];
  if (spec.kind === 'literal') return value === spec.value ? [] : [issue(path, 'const', `Expected ${JSON.stringify(spec.value)}.`)];
  if (spec.kind === 'enum') return spec.values.includes(value as JSONPrimitive) ? [] : [issue(path, 'enum', `Expected one of ${spec.values.map(String).join(', ')}.`)];
  if (spec.kind === 'array') {
    if (!Array.isArray(value)) return [issue(path, 'type', 'Expected an array.')];
    const issues = spec.minItems != null && value.length < spec.minItems ? [issue(path, 'minItems', `Expected at least ${spec.minItems} items.`)] : [];
    return issues.concat(value.flatMap((item, index) => validateAt(spec.item, item, `${path}[${index}]`, seen)));
  }
  if (spec.kind === 'record') {
    if (!isPlainObject(value)) return [issue(path, 'type', 'Expected an object record.')];
    return Object.entries(value).flatMap(([key, item]) => validateAt(spec.value, item, `${path}.${escapePath(key)}`, seen));
  }
  if (spec.kind === 'union') {
    const attempts = (spec.options as readonly SchemaSpec[]).map((option: SchemaSpec) => validateAt(option, value, path, new Set(seen)));
    return attempts.some((attempt: ValidationIssue[]) => attempt.length === 0) ? [] : [issue(path, 'union', 'Value did not match any supported shape.')];
  }
  if (spec.kind === 'json') return validateJson(value, path, seen);
  if (!isPlainObject(value)) return [issue(path, 'type', 'Expected an object.')];
  if (seen.has(value)) return [issue(path, 'cycle', 'Cyclic objects are not valid portable state.')];
  seen.add(value);
  const issues: ValidationIssue[] = [];
  const properties = spec.properties as ObjectShape;
  for (const [key, property] of Object.entries(properties)) {
    const present = Object.prototype.hasOwnProperty.call(value, key);
    if (!present && property.kind !== 'optional') issues.push(issue(`${path}.${escapePath(key)}`, 'required', 'Required value is missing.'));
    if (present) issues.push(...validateAt(property, value[key], `${path}.${escapePath(key)}`, seen));
  }
  if (!spec.allowUnknown) {
    for (const key of Object.keys(value)) {
      if (!(key in properties)) issues.push(issue(`${path}.${escapePath(key)}`, 'unknown', 'Unknown property is not allowed.'));
    }
  }
  seen.delete(value);
  return issues;
}

function validateJson(value: unknown, path: string, seen: Set<object>): ValidationIssue[] {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return [];
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [issue(path, 'json', 'JSON numbers must be finite.')];
  if (Array.isArray(value)) {
    if (seen.has(value)) return [issue(path, 'cycle', 'Cyclic values are not JSON.')];
    seen.add(value);
    const issues = value.flatMap((item, index) => validateJson(item, `${path}[${index}]`, seen));
    seen.delete(value);
    return issues;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return [issue(path, 'cycle', 'Cyclic values are not JSON.')];
    seen.add(value);
    const issues = Object.entries(value).flatMap(([key, item]) => validateJson(item, `${path}.${escapePath(key)}`, seen));
    seen.delete(value);
    return issues;
  }
  return [issue(path, 'json', 'Value is not JSON-safe.')];
}

export function toJsonSchema(spec: SchemaSpec | OptionalSpec<SchemaSpec>): Record<string, unknown> {
  if (spec.kind === 'optional') return toJsonSchema(spec.inner);
  if (spec.kind === 'string') return compact({ type: 'string', minLength: spec.minLength, pattern: spec.pattern, format: spec.format });
  if (spec.kind === 'number') return compact({ type: spec.integer ? 'integer' : 'number', minimum: spec.minimum });
  if (spec.kind === 'boolean') return { type: 'boolean' };
  if (spec.kind === 'literal') return { const: spec.value, type: spec.value === null ? 'null' : typeof spec.value };
  if (spec.kind === 'enum') return { enum: [...spec.values] };
  if (spec.kind === 'array') return compact({ type: 'array', items: toJsonSchema(spec.item), minItems: spec.minItems });
  if (spec.kind === 'record') return { type: 'object', additionalProperties: toJsonSchema(spec.value) };
  if (spec.kind === 'union') return { anyOf: (spec.options as readonly SchemaSpec[]).map(toJsonSchema) };
  if (spec.kind === 'json') return {};
  const properties = spec.properties as ObjectShape;
  const required = Object.entries(properties).filter(([, child]) => child.kind !== 'optional').map(([key]) => key);
  return {
    type: 'object',
    properties: Object.fromEntries(Object.entries(properties).map(([key, child]) => [key, toJsonSchema(child)])),
    required,
    additionalProperties: spec.allowUnknown,
  };
}

function compact(input: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function issue(path: string, code: string, message: string): ValidationIssue {
  return { path, code, message };
}

function escapePath(value: string) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) ? value : JSON.stringify(value);
}
