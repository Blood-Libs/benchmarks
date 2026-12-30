#!/usr/bin/env node
// Deterministic fixture generator for 18-graphql-parser (Blood graphql_parser vs Rust graphql-parser 0.4.1).
// Format:
//   Section 1: 120 GraphQL Executable Query documents separated by \x1e (ASCII RS)
//   \0
//   Section 2: 36 GraphQL Schema SDL documents separated by \x1e (ASCII RS)

import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = dirname(fileURLToPath(import.meta.url));

const queries = [];
for (let i = 0; i < 120; i++) {
  const kind = i % 4;
  if (kind === 0) {
    queries.push(`# Catalog query batch ${i}
query GetCatalog_${i}($orgId: ID!, $limit: Int = 25, $filter: ProductFilter = { active: true, minPrice: 10.5 }) {
  organization(id: $orgId) @cacheControl(maxAge: 60) {
    id
    slug
    displayName: name
    products(first: $limit, filter: $filter, tags: ["featured", "bestseller", "v${i}"]) {
      totalCount
      edges {
        cursor
        node {
          ...ProductCore_${i}
          ... on DigitalProduct {
            downloadUrl
            fileSizeBytes
          }
          ... on PhysicalProduct {
            weightGrams
            dimensions { width height depth }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}

fragment ProductCore_${i} on Product {
  id
  sku
  title
  priceCents
  currency
  rating
  categories(limit: 5) { id name slug }
}`);
  } else if (kind === 1) {
    queries.push(`mutation CreateOrder_${i}($input: CreateOrderInput!, $dryRun: Boolean = false) {
  createOrder(input: $input, dryRun: $dryRun) {
    ok
    order {
      id
      number
      status
      subtotalCents
      taxCents
      totalCents
      customer {
        id
        email
        tier
      }
      items {
        lineId
        productId
        quantity
        unitPriceCents
        metadata { key value }
      }
    }
    errors { code field message }
  }
}`);
  } else if (kind === 2) {
    queries.push(`subscription OnOrderEvents_${i}($tenant: String!, $statuses: [OrderStatus!]!) {
  orderEvents(tenant: $tenant, statuses: $statuses) {
    eventId
    occurredAt
    sequence
    payload {
      ... on OrderCreated { orderId totalCents }
      ... on OrderPaid { orderId paymentRef amountCents }
      ... on OrderShipped { orderId trackingCode carrier }
    }
  }
}`);
  } else {
    queries.push(`{
  viewer {
    id
    handle
    notifications(unreadOnly: true, limit: ${(i % 20) + 5}) {
      id
      title
      body
      read
      createdAt
    }
    workspaces {
      id
      name
      role
      metrics(window: LAST_30_DAYS) {
        requests
        errorRate
        p95LatencyMs
      }
    }
  }
}`);
  }
}

const schemas = [];
for (let i = 0; i < 36; i++) {
  schemas.push(`schema {
  query: Query
  mutation: Mutation
  subscription: Subscription
}

scalar DateTime
scalar JSON
scalar Decimal

directive @auth(requires: Role = USER) on FIELD_DEFINITION | OBJECT
directive @cacheControl(maxAge: Int!, scope: CacheScope = PUBLIC) on FIELD_DEFINITION | OBJECT

enum Role {
  ADMIN
  EDITOR
  USER
  GUEST
}

enum CacheScope {
  PUBLIC
  PRIVATE
}

enum OrderStatus_${i} {
  DRAFT
  PENDING
  PAID
  SHIPPED
  CANCELLED
}

interface Node {
  id: ID!
  createdAt: DateTime!
}

"""
Primary account entity for service domain ${i}.
"""
type User_${i} implements Node @auth(requires: USER) {
  id: ID!
  createdAt: DateTime!
  email: String!
  name: String
  role: Role!
  orders(first: Int = 20, after: String, status: OrderStatus_${i}): [Order_${i}!]!
}

type Order_${i} implements Node {
  id: ID!
  createdAt: DateTime!
  number: String!
  status: OrderStatus_${i}!
  total: Decimal!
  items: [OrderItem_${i}!]!
  metadata: JSON
}

type OrderItem_${i} {
  id: ID!
  sku: String!
  quantity: Int!
  unitPrice: Decimal!
}

union SearchResult_${i} = User_${i} | Order_${i}

input OrderFilter_${i} {
  status: OrderStatus_${i}
  minTotal: Decimal
  search: String
  tags: [String!]
}

type Query {
  node(id: ID!): Node
  user(id: ID!): User_${i}
  search(query: String!, limit: Int = 10): [SearchResult_${i}!]!
  orders(filter: OrderFilter_${i}): [Order_${i}!]!
}

type Mutation {
  cancelOrder(id: ID!, reason: String): Order_${i}!
}

type Subscription {
  orderUpdated(orderId: ID!): Order_${i}!
}

extend type User_${i} {
  lastLoginAt: DateTime
}`);
}

const payload = Buffer.from(queries.join('\x1e') + '\0' + schemas.join('\x1e'), 'utf8');
const outPath = join(DIR, 'fixture.bin');
writeFileSync(outPath, payload);
console.log(`wrote ${outPath} (${payload.length} bytes, ${queries.length} queries + ${schemas.length} schemas)`);
