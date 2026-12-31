#!/usr/bin/env node
// Deterministic OpenAPI 3.0.3 JSON benchmark fixture generator for 78-openapi.
// Generates a '\0'-delimited corpus of realistic OpenAPI 3.0.3 JSON specifications
// (Petstore/SaaS API-like with info, servers, tags, paths with GET/POST/PUT/DELETE/PATCH,
// parameters, requestBody, responses with status codes & default, components.schemas,
// components.parameters, components.responses, components.securitySchemes, and security).
// Pure deterministic Mulberry32 PRNG — zero Math.random(), zero wall-clock reads.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = join(__dirname, 'fixture.bin');

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(0x780a9103);
const randInt = (lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));

const DOMAINS = [
  { api: 'Petstore', res: ['pets', 'orders', 'owners', 'vaccines', 'clinics'] },
  { api: 'Commerce', res: ['products', 'carts', 'invoices', 'shipments', 'coupons'] },
  { api: 'Ledger', res: ['accounts', 'transfers', 'entries', 'budgets', 'audits'] },
  { api: 'Telemetry', res: ['metrics', 'alerts', 'dashboards', 'probes', 'incidents'] },
  { api: 'Identity', res: ['users', 'roles', 'tokens', 'sessions', 'tenants'] },
  { api: 'Logistics', res: ['warehouses', 'parcels', 'routes', 'carriers', 'manifests'] },
];

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const singular = (s) => (s.endsWith('s') ? s.slice(0, -1) : s);

function buildSpec(idx) {
  const dom = DOMAINS[idx % DOMAINS.length];
  const rev = Math.floor(idx / DOMAINS.length) + 1;
  const major = 1 + (idx % 4);
  const minor = randInt(0, 12);
  const patch = randInt(0, 9);
  const version = `${major}.${minor}.${patch}`;
  const title = `${dom.api} Service API v${rev}`;

  const paths = {};
  const schemas = {
    Error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'integer', format: 'int32', minimum: 100, maximum: 599 },
        message: { type: 'string', minLength: 1, maxLength: 512 },
        requestId: { type: 'string', format: 'uuid' },
        details: { type: 'array', items: { type: 'string' } },
      },
    },
    PageMeta: {
      type: 'object',
      required: ['total', 'limit', 'offset'],
      properties: {
        total: { type: 'integer', format: 'int64', minimum: 0 },
        limit: { type: 'integer', format: 'int32', minimum: 1, maximum: 200 },
        offset: { type: 'integer', format: 'int32', minimum: 0 },
        nextCursor: { type: 'string', nullable: true },
      },
    },
    StatusEnum: {
      type: 'string',
      enum: ['active', 'pending', 'suspended', 'archived'],
    },
  };

  const tags = [];
  const resSubset = [dom.res[idx % dom.res.length], dom.res[(idx + 2) % dom.res.length]];
  for (let r = 0; r < resSubset.length; r++) {
    const plural = resSubset[r];
    const sing = singular(plural);
    const modelName = cap(sing);
    const createName = `Create${modelName}Request`;
    const listName = `${modelName}ListResponse`;

    tags.push({
      name: plural,
      description: `Operations managing ${plural} resources in ${dom.api}`,
    });

    schemas[modelName] = {
      type: 'object',
      required: ['id', 'name', 'status', 'createdAt'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', minLength: 1, maxLength: 120 },
        status: { $ref: '#/components/schemas/StatusEnum' },
        priority: { type: 'integer', format: 'int32', minimum: 0, maximum: 100 },
        score: { type: 'number', format: 'double', minimum: 0.0, maximum: 1.0 },
        enabled: { type: 'boolean' },
        labels: { type: 'array', items: { type: 'string' }, uniqueItems: true },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time', nullable: true },
      },
    };

    schemas[createName] = {
      type: 'object',
      required: ['name'],
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 120 },
        priority: { type: 'integer', format: 'int32', minimum: 0, maximum: 100 },
        enabled: { type: 'boolean' },
        labels: { type: 'array', items: { type: 'string' } },
      },
    };

    schemas[listName] = {
      type: 'object',
      required: ['items', 'meta'],
      properties: {
        items: { type: 'array', items: { $ref: `#/components/schemas/${modelName}` } },
        meta: { $ref: '#/components/schemas/PageMeta' },
      },
    };

    // Collection path: /<plural> (GET + POST)
    const collPath = `/${plural}`;
    const collItem = {
      summary: `${cap(plural)} collection endpoint`,
      get: {
        tags: [plural],
        summary: `List ${plural}`,
        operationId: `list${cap(plural)}`,
        parameters: [
          { $ref: '#/components/parameters/LimitParam' },
          { $ref: '#/components/parameters/OffsetParam' },
          {
            name: 'status',
            in: 'query',
            required: false,
            description: `Filter ${plural} by lifecycle status`,
            schema: { $ref: '#/components/schemas/StatusEnum' },
          },
        ],
        responses: {
          '200': {
            description: `Paginated list of ${plural}`,
            content: {
              'application/json': {
                schema: { $ref: `#/components/schemas/${listName}` },
              },
            },
          },
          '400': { $ref: '#/components/responses/BadRequest' },
          default: {
            description: 'Unexpected error',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/Error' },
              },
            },
          },
        },
      },
      post: {
        tags: [plural],
        summary: `Create a new ${sing}`,
        operationId: `create${modelName}`,
        parameters: [{ $ref: '#/components/parameters/RequestIdHeader' }],
        requestBody: {
          required: true,
          description: `${modelName} creation payload`,
          content: {
            'application/json': {
              schema: { $ref: `#/components/schemas/${createName}` },
            },
          },
        },
        responses: {
          '201': {
            description: `Created ${sing}`,
            content: {
              'application/json': {
                schema: { $ref: `#/components/schemas/${modelName}` },
              },
            },
          },
          '400': { $ref: '#/components/responses/BadRequest' },
          '401': { $ref: '#/components/responses/Unauthorized' },
        },
      },
    };
    paths[collPath] = collItem;

    // Item path: /<plural>/{id} (GET + PUT + DELETE, plus optional PATCH)
    const itemPath = `/${plural}/{${sing}Id}`;
    const idParam = {
      name: `${sing}Id`,
      in: 'path',
      required: true,
      description: `Unique identifier of the ${sing}`,
      schema: { type: 'string', format: 'uuid' },
    };
    const itemObj = {
      summary: `Single ${sing} resource operations`,
      parameters: [idParam],
      get: {
        tags: [plural],
        summary: `Fetch ${sing} by ID`,
        operationId: `get${modelName}ById`,
        responses: {
          '200': {
            description: `${modelName} details`,
            content: {
              'application/json': {
                schema: { $ref: `#/components/schemas/${modelName}` },
              },
            },
          },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
      put: {
        tags: [plural],
        summary: `Replace ${sing}`,
        operationId: `replace${modelName}`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: `#/components/schemas/${createName}` },
            },
          },
        },
        responses: {
          '200': {
            description: `Updated ${sing}`,
            content: {
              'application/json': {
                schema: { $ref: `#/components/schemas/${modelName}` },
              },
            },
          },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
      delete: {
        tags: [plural],
        summary: `Delete ${sing}`,
        // Omit operationId on every 4th resource to cover None branch cleanly
        ...((idx + r) % 4 === 0 ? {} : { operationId: `delete${modelName}` }),
        responses: {
          '204': { description: `${modelName} deleted` },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      },
    };
    if ((idx + r) % 2 === 0) {
      itemObj.patch = {
        tags: [plural],
        summary: `Partially update ${sing}`,
        operationId: `patch${modelName}`,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: `#/components/schemas/${createName}` },
            },
          },
        },
        responses: {
          '200': {
            description: `Patched ${sing}`,
            content: {
              'application/json': {
                schema: { $ref: `#/components/schemas/${modelName}` },
              },
            },
          },
          '400': { $ref: '#/components/responses/BadRequest' },
          '404': { $ref: '#/components/responses/NotFound' },
        },
      };
    }
    paths[itemPath] = itemObj;
  }

  return {
    openapi: '3.0.3',
    info: {
      title,
      version,
      description: `Deterministic OpenAPI 3.0.3 specification #${idx} for ${dom.api}`,
      contact: {
        name: `${dom.api} Platform Team`,
        email: `api-${idx}@example.org`,
      },
      license: {
        name: 'Apache-2.0',
        url: 'https://www.apache.org/licenses/LICENSE-2.0.html',
      },
    },
    servers: [
      { url: `https://api.example.org/${dom.api.toLowerCase()}/v${major}`, description: 'Production' },
      { url: `https://staging.example.org/${dom.api.toLowerCase()}/v${major}`, description: 'Staging' },
    ],
    tags,
    paths,
    components: {
      schemas,
      parameters: {
        LimitParam: {
          name: 'limit',
          in: 'query',
          required: false,
          description: 'Maximum items to return',
          schema: { type: 'integer', format: 'int32', minimum: 1, maximum: 200 },
        },
        OffsetParam: {
          name: 'offset',
          in: 'query',
          required: false,
          description: 'Pagination offset',
          schema: { type: 'integer', format: 'int32', minimum: 0 },
        },
        RequestIdHeader: {
          name: 'X-Request-ID',
          in: 'header',
          required: false,
          description: 'Client correlation identifier',
          schema: { type: 'string', format: 'uuid' },
        },
      },
      responses: {
        BadRequest: {
          description: 'Invalid request parameters or payload',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/Error' } },
          },
        },
        Unauthorized: {
          description: 'Authentication credentials missing or invalid',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/Error' } },
          },
        },
        NotFound: {
          description: 'Requested resource was not found',
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/Error' } },
          },
        },
      },
      securitySchemes: {
        apiKeyAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Service API key',
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'JWT bearer token',
        },
        oauth2Client: {
          type: 'oauth2',
          flows: {
            clientCredentials: {
              tokenUrl: 'https://auth.example.org/oauth/token',
              scopes: {
                'read:resources': 'Read API resources',
                'write:resources': 'Mutate API resources',
              },
            },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
  };
}

const DOC_COUNT = 18; // 18 complete OpenAPI 3.0.3 JSON specs -> ~170 KB
const docs = [];
for (let i = 0; i < DOC_COUNT; i++) {
  const s = JSON.stringify(buildSpec(i));
  if (s.includes('\0')) throw new Error('unexpected NUL byte');
  docs.push(Buffer.from(s, 'utf8'));
}

const parts = [];
for (let i = 0; i < docs.length; i++) {
  if (i > 0) parts.push(Buffer.from([0]));
  parts.push(docs[i]);
}
const out = Buffer.concat(parts);
writeFileSync(OUT_PATH, out);
const hash = createHash('sha256').update(out).digest('hex');
console.log(`wrote ${OUT_PATH} (${out.length} bytes, docs=${DOC_COUNT}, sha256=${hash})`);
