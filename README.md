# Product Browser

A Node.js + PostgreSQL backend that lets you browse ~200,000 products (newest first), filter by category, and paginate — fast.

## Live Demo

> **API:** `https://your-app.onrender.com/api/products`  
> **UI:** `https://your-app.onrender.com`

---

## What I chose and why

### Stack
| Layer | Choice | Why |
|---|---|---|
| Runtime | Node.js (Express) | Familiar, minimal boilerplate, great pg library |
| Database | PostgreSQL (Neon / Supabase) | Best-in-class index support, row-level stability, free tiers |

### Pagination: keyset (cursor) instead of OFFSET

`OFFSET N` forces the database to scan and discard the first N rows on every request. At page 1000 of 200k products, that's 19,980 wasted rows per query — and it gets slower with every page.

**Keyset pagination** instead remembers the `(created_at, id)` of the last row you saw, and asks Postgres for "rows that come strictly before that point". Because we index on `(created_at DESC, id DESC)`, Postgres can jump straight to the right B-tree position in O(log N) time, no matter which page you're on.

```sql
-- Example: "Give me the next 20 products after cursor"
SELECT id, name, category, price, created_at, updated_at
FROM   products
WHERE  (created_at, id) < ($1, $2)   -- keyset condition
ORDER  BY created_at DESC, id DESC
LIMIT  21;                             -- +1 to detect hasNextPage
```

### Stable results while data changes

If 50 new products are inserted while someone is mid-browse, they get a newer `created_at` than the cursor the user holds. Our `WHERE (created_at, id) < cursor` clause means those new rows never appear in the middle of an existing session. No duplicates, no skips.

### Indexes

```sql
-- All products, newest first
CREATE INDEX idx_products_created_at_id
  ON products (created_at DESC, id DESC);

-- Category filter + newest first
CREATE INDEX idx_products_category_created_at_id
  ON products (category, created_at DESC, id DESC);
```

Both queries (with and without category filter) hit an index directly — no sequential scans.

---

## Seed script

```bash
npm run seed
```

Uses a single `INSERT … SELECT * FROM unnest(…)` call per batch instead of a per-row loop. PostgreSQL expands the arrays internally — no round-trips per row. 200,000 products insert in ~5–10 seconds.

---

## API

### `GET /api/products`

| Param | Type | Default | Description |
|---|---|---|---|
| `limit` | int | 20 | Page size (1–100) |
| `cursor` | string | — | Opaque token from previous response |
| `category` | string | — | Filter by category |

**Response:**
```json
{
  "data": [
    {
      "id": "199999",
      "name": "Ultra Gadget 42",
      "category": "Electronics",
      "price": 149.99,
      "created_at": "2025-06-01T10:30:00.000Z",
      "updated_at": "2025-06-02T08:00:00.000Z"
    }
  ],
  "pagination": {
    "limit": 20,
    "hasNextPage": true,
    "nextCursor": "eyJjIjoiMjAyNS0wNi0wMVQxMDozMDowMC4wMDBaIiwiaSI6IjE5OTk5OSJ9"
  }
}
```

### `GET /api/products/categories`
Returns the list of valid category strings.

### `GET /api/products/:id`
Returns a single product.

### `GET /api/health`
Health check.

---

## Local setup

```bash
# 1. Clone and install
npm install

# 2. Create .env (copy from .env.example)
cp .env.example .env
# Fill in your DATABASE_URL

# 3. Seed the database
npm run seed

# 4. Start the server
npm start
# or for development:
npm run dev
```

---

## Deploy to Render + Neon

1. Create a free Postgres database at [neon.tech](https://neon.tech)
2. Copy the connection string
3. Push this repo to GitHub
4. Create a new **Web Service** on [render.com](https://render.com), point it at your repo
5. Add env var `DATABASE_URL` in the Render dashboard
6. SSH into Render (or use the shell tab) and run `npm run seed` once

---

## What I'd improve with more time

- **Search** – full-text search on product names via `tsvector` index
- **Total count** – an approximate `COUNT` using `pg_stat_user_tables` for display without blocking
- **Rate limiting** – `express-rate-limit` to prevent abuse
- **Caching** – Redis layer for the first page (most common request)
- **Streaming** – For large exports, stream rows with a cursor instead of loading into memory
- **Tests** – Integration tests against a local Postgres for the pagination edge cases (cursor at boundary, last page, etc.)

---

## How I used AI

- **What it helped with:** Scaffolding Express boilerplate, the `unnest()` seed approach, writing the README table, and the UI skeleton.
- **What I caught and fixed:** AI initially suggested using `updated_at` as the cursor column — I changed it to `created_at` because `updated_at` changes when a product is edited, which would break stable pagination mid-session. The cursor must be on a column that doesn't change after insertion.
