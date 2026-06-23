/**
 * GET /api/products
 *
 * Query params:
 *   limit    – page size, 1–100, default 20
 *   cursor   – opaque string returned by the previous page (base64 JSON)
 *   category – optional category filter
 *
 * Why cursor-based (keyset) pagination instead of OFFSET?
 * --------------------------------------------------------
 * With OFFSET the database must scan and discard all preceding rows on every
 * request. For page 1000 of 200,000 products that means scanning ~20,000 rows
 * just to throw them away — and the further you paginate, the slower it gets.
 *
 * With keyset pagination we remember the (created_at, id) of the last row we
 * saw and ask Postgres for "rows that come after that point". Because we have
 * an index on (created_at DESC, id DESC) (and a separate one that includes
 * category), Postgres can jump directly to the right position in the B-tree
 * and return the next page in O(log N) time regardless of which page you're on.
 *
 * Stable pagination while data changes
 * -------------------------------------
 * If 50 new products are inserted while a user is browsing, those products get
 * newer timestamps than the cursor the user holds. Our query asks for rows
 * strictly *before* the cursor, so new products never intrude mid-session and
 * no existing product is skipped or repeated. Products updated (updated_at
 * changes) but whose created_at stays the same are also unaffected.
 */

const express = require("express");
const router = express.Router();
const pool = require("../db");

const VALID_CATEGORIES = [
  "Electronics",
  "Clothing",
  "Books",
  "Home & Garden",
  "Sports",
  "Toys",
  "Beauty",
  "Automotive",
  "Food & Grocery",
  "Music",
];

// Encode cursor to an opaque base64 string so callers treat it as a token
function encodeCursor(createdAt, id) {
  return Buffer.from(JSON.stringify({ c: createdAt, i: id })).toString(
    "base64url"
  );
}

function decodeCursor(token) {
  try {
    const { c, i } = JSON.parse(Buffer.from(token, "base64url").toString());
    if (!c || !i) throw new Error();
    return { createdAt: new Date(c), id: BigInt(i) };
  } catch {
    return null;
  }
}

// GET /api/products
router.get("/", async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 20, 1), 100);
  const category = req.query.category || null;
  const cursorToken = req.query.cursor || null;

  // Validate category
  if (category && !VALID_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: "Invalid category" });
  }

  // Decode cursor
  let cursor = null;
  if (cursorToken) {
    cursor = decodeCursor(cursorToken);
    if (!cursor) {
      return res.status(400).json({ error: "Invalid cursor" });
    }
  }

  try {
    let query, params;

    if (!cursor && !category) {
      // First page, no filter — simplest and fastest path
      query = `
        SELECT id, name, category, price, created_at, updated_at
        FROM products
        ORDER BY created_at DESC, id DESC
        LIMIT $1
      `;
      params = [limit + 1]; // fetch one extra to detect if there's a next page
    } else if (!cursor && category) {
      query = `
        SELECT id, name, category, price, created_at, updated_at
        FROM products
        WHERE category = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
      `;
      params = [category, limit + 1];
    } else if (cursor && !category) {
      // Keyset condition: (created_at, id) strictly before cursor
      // The OR handles ties on created_at by falling back to id comparison
      query = `
        SELECT id, name, category, price, created_at, updated_at
        FROM products
        WHERE (created_at, id) < ($1, $2)
        ORDER BY created_at DESC, id DESC
        LIMIT $3
      `;
      params = [cursor.createdAt.toISOString(), cursor.id, limit + 1];
    } else {
      // Both cursor and category
      query = `
        SELECT id, name, category, price, created_at, updated_at
        FROM products
        WHERE category = $1
          AND (created_at, id) < ($2, $3)
        ORDER BY created_at DESC, id DESC
        LIMIT $4
      `;
      params = [category, cursor.createdAt.toISOString(), cursor.id, limit + 1];
    }

    const { rows } = await pool.query(query, params);

    // Determine if there are more pages
    const hasNextPage = rows.length > limit;
    const items = hasNextPage ? rows.slice(0, limit) : rows;

    // Build next cursor from the last item returned
    const nextCursor =
      hasNextPage && items.length > 0
        ? encodeCursor(
            items[items.length - 1].created_at.toISOString(),
            items[items.length - 1].id.toString()
          )
        : null;

    res.json({
      data: items.map((r) => ({
        id: r.id.toString(),
        name: r.name,
        category: r.category,
        price: parseFloat(r.price),
        created_at: r.created_at,
        updated_at: r.updated_at,
      })),
      pagination: {
        limit,
        hasNextPage,
        nextCursor,
        // Echo back current cursor so clients can cache it
        currentCursor: cursorToken || null,
      },
    });
  } catch (err) {
    console.error("Error fetching products:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/products/categories  – list of available categories
router.get("/categories", (_req, res) => {
  res.json({ categories: VALID_CATEGORIES });
});

// GET /api/products/:id  – single product
router.get("/:id", async (req, res) => {
  const id = req.params.id;
  if (!/^\d+$/.test(id)) {
    return res.status(400).json({ error: "Invalid id" });
  }

  try {
    const { rows } = await pool.query(
      "SELECT id, name, category, price, created_at, updated_at FROM products WHERE id = $1",
      [id]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Not found" });
    const r = rows[0];
    res.json({
      id: r.id.toString(),
      name: r.name,
      category: r.category,
      price: parseFloat(r.price),
      created_at: r.created_at,
      updated_at: r.updated_at,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  }
});

module.exports = router;
