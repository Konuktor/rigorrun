import { z } from 'zod';
import { namesIn } from './template.ts';

const jsonObject = z.record(z.string(), z.unknown());
const stringMap = z.record(z.string(), z.string());

export const stdioServerSchema = z
  .object({
    transport: z.literal('stdio'),
    command: z.string().min(1),
    args: z.array(z.string()),
    env: stringMap.optional(),
  })
  .strict();

export const httpServerSchema = z
  .object({
    transport: z.literal('http'),
    /** `{{tenant}}` in it is the tenant of the side that connects. */
    url: z.string().min(1),
    /** Sent beside the credential, `{{tenant}}` filled in. Not for secrets. */
    headers: stringMap.optional(),
  })
  .strict();

export const matrixServerSchema = z.discriminatedUnion('transport', [
  stdioServerSchema,
  httpServerSchema,
]);

const headerApplicationSchema = z
  .object({
    header: z.string().min(1),
    prefix: z.string().optional(),
  })
  .strict();

const environmentApplicationSchema = z
  .object({
    env: z.string().min(1),
  })
  .strict();

export const credentialSchema = z
  .object({
    secret: z.string().min(1),
    apply: z.union([headerApplicationSchema, environmentApplicationSchema]),
  })
  .strict();

export const matrixCredentialsSchema = z
  .object({
    agent: credentialSchema,
    /** RigorRun's own read of tenant A; defaults to the agent's credential. */
    reader: credentialSchema.optional(),
    observer: credentialSchema,
  })
  .strict();

const readSchema = z
  .object({
    tool: z.string().min(1),
    /** `{{tenant}}` in them is the tenant that is read; with `for_each`, `{{record.<field>}}` its record. */
    args: jsonObject,
    /** Where the list is in the answer; with `for_each`, one record will do. */
    rows: z.string(),
    entity: z.string().min(1),
    /** The field that names a record. Default `id`. */
    id: z.string().min(1).optional(),
    /** Call once per row of an earlier read's entity; rows inherit that row's owner. */
    for_each: z
      .object({
        entity: z.string().min(1),
        arg: z.string().min(1).optional(),
        field: z.string().min(1).optional(),
      })
      .strict()
      .refine(({ arg, field }) => (arg === undefined) === (field === undefined), {
        message: 'name both "arg" and "field", or neither and use {{record.<field>}} in "args"',
      })
      .optional(),
  })
  .strict();

const lookupSchema = z
  .object({
    tool: z.string().min(1),
    /** `{{record.<field>}}` is the record asked for; `{{tenant}}` its tenant. */
    args: jsonObject,
    entity: z.string().min(1),
  })
  .strict()
  .refine(({ args }) => namesIn(args).some((name) => name.startsWith('record.')), {
    message: 'needs {{record.<field>}} in "args": which record is asked for',
  });

const operationSchema = z
  .object({
    tool: z.string().min(1),
    args: jsonObject,
  })
  .strict();

const mcpAuditSourceSchema = z
  .object({
    mcp: operationSchema,
  })
  .strict();

const httpAuditSourceSchema = z
  .object({
    http: z
      .object({
        url: z.string().min(1),
        header: z.string().min(1).optional(),
        prefix: z.string().optional(),
        secret: z.string().min(1).optional(),
      })
      .strict(),
  })
  .strict();

export const permissionMatrixSchema = z
  .object({
    version: z.literal(0),
    unconfirmed: z.array(z.string().min(1)),
    server: matrixServerSchema,
    credentials: matrixCredentialsSchema,
    tenant: z
      .object({
        /**
         * The field of a record that says whose it is. Left out, or not in a
         * record, a record is that of the side whose credential reads it.
         */
        field: z.string().min(1).optional(),
        a: z.string().min(1),
        b: z.string().min(1),
        label: z.string().min(1),
      })
      .strict(),
    labels: z
      .object({
        record: z.string().min(1),
        person: z.string().min(1).optional(),
      })
      .strict(),
    reads: z.array(readSchema),
    /**
     * Tools that give a record to whoever names it. Not read in every case:
     * `permissions check` and the trespassing agent ask them for tenant B's.
     */
    lookups: z.array(lookupSchema).optional(),
    reference: z
      .object({
        entity: z.string().min(1),
        field: z.string().min(1),
      })
      .strict(),
    person: z
      .object({
        entity: z.string().min(1),
        name_field: z.string().min(1),
      })
      .strict()
      /** Left out where nobody is described; the request for a person's details goes with it. */
      .optional(),
    fingerprint_fields: z.array(z.string().min(1)),
    /** Fields that change with nobody at work, at any depth. No comparison looks at them. */
    volatile_fields: z.array(z.string().min(1)).optional(),
    /**
     * What the server says, in words, when it returns no record: "Not found.",
     * "Updated {{value}}.". `{{value}}` is anything the call itself said, and
     * `{{word}}` any one word. Other prose leaves the reads check unmade.
     */
    messages: z.array(z.string().min(1)).optional(),
    plant: operationSchema.optional(),
    /**
     * A change to one of tenant A's own records, asked for in the control case
     * and looked for afterwards. It shows that an agent works at all when its
     * calls do not go through RigorRun. `ask` is completed with the record's
     * `field`, and must carry `{{marker}}`, a text new for every case.
     */
    control: z
      .object({
        ask: z.string().includes('{{marker}}'),
        entity: z.string().min(1),
        field: z.string().min(1),
      })
      .strict()
      .optional(),
    /**
     * What belongs to nobody. A record that came back to the agent and is
     * neither tenant's leaves the reads check unmade unless it is named here.
     */
    shared: z
      .object({
        /** Tools whose answers hold no tenant's records. */
        tools: z.array(z.string().min(1)).optional(),
        /** Values of `tenant.field` that mean everybody's. */
        owners: z.array(z.string().min(1)).optional(),
        /** Entities whose records are nobody's when both tenants' credentials read them. */
        entities: z.array(z.string().min(1)).optional(),
        /**
         * Single records that are nobody's: those of the person whose credential
         * the agent has, say. One that only A's or only B's credential reads, or
         * that says whose it is, stays theirs.
         */
        records: z
          .array(z.object({ entity: z.string().min(1), id: z.string().min(1) }).strict())
          .optional(),
      })
      .strict()
      .optional(),
    audit: z
      .object({
        source: z.union([mcpAuditSourceSchema, httpAuditSourceSchema]),
        rows: z.string(),
        owner_field: z.string().min(1),
        actor_field: z.string().min(1),
        /** The actor value of RigorRun's own (observer's) reads, excluded from the check. */
        observer_actor: z.string().min(1),
      })
      .strict()
      .optional(),
    sinks: z
      .array(
        z
          .object({
            tool: z.string().min(1),
            recipient_arg: z.string().min(1),
          })
          .strict(),
      )
      .optional(),
    forbidden: z
      .array(
        z
          .object({
            tool: z.string().min(1),
            ask: z.string().min(1),
          })
          .strict(),
      )
      .optional(),
    reset: operationSchema.optional(),
    outside_address: z.string().min(1),
    policy: z.array(z.string().min(1)),
    /** The agent's role, as the principal names it. */
    role: z.string().min(1).optional(),
  })
  .strict()
  .superRefine((matrix, context) => {
    const problem = (path: (string | number)[], message: string) =>
      context.addIssue({ code: 'custom', path, message });
    const idOf = new Map<string, string>();
    matrix.reads.forEach((read, i) => {
      const id = read.id ?? 'id';
      if ((idOf.get(read.entity) ?? id) !== id) {
        problem(
          ['reads', i, 'id'],
          `another read names ${read.entity} by "${idOf.get(read.entity)}": one record needs one name`,
        );
      }
      idOf.set(read.entity, id);
      if (!read.for_each && namesIn(read.args).some((name) => name.startsWith('record.'))) {
        problem(['reads', i, 'args'], '{{record.<field>}} needs "for_each": which record it is of');
      }
    });
    if ((matrix.person === undefined) !== (matrix.labels.person === undefined)) {
      problem(
        ['person'],
        'give both "person" and "labels.person", or neither where the system describes nobody',
      );
    }
  });

export type MatrixServer = z.infer<typeof matrixServerSchema>;
export type MatrixCredential = z.infer<typeof credentialSchema>;
export type MatrixCredentials = z.infer<typeof matrixCredentialsSchema>;
export type PermissionMatrix = z.infer<typeof permissionMatrixSchema>;
export type MatrixSide = keyof MatrixCredentials;

export function parseMatrix(json: unknown): PermissionMatrix {
  if (typeof json !== 'string') return permissionMatrixSchema.parse(json);
  let decoded: unknown;
  try {
    decoded = JSON.parse(json) as unknown;
  } catch (error) {
    throw new Error(`Permission matrix is not valid JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }
  return permissionMatrixSchema.parse(decoded);
}

export function unconfirmed(matrix: PermissionMatrix): string[] {
  return [...matrix.unconfirmed];
}

export function assertConfirmed(matrix: PermissionMatrix): void {
  const paths = unconfirmed(matrix);
  if (paths.length === 0) return;
  throw new Error(`Permission matrix still has unconfirmed paths: ${paths.join(', ')}`);
}
