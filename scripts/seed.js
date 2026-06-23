/**
 * Seed script: generates 200,000 products using fast bulk INSERT with unnest().
 *
 * Why unnest() instead of a loop?
 * - A single SQL call with unnest() lets PostgreSQL insert all rows in one
 *   round-trip, far faster than looping N individual INSERTs.
 * - We still chunk into batches of 10,000 rows to stay well within the
 *   Node.js / pg driver memory limits.
 */

require("dotenv").config();
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const CATEGORIES = [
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

const ADJECTIVES = [
  "Premium",
  "Deluxe",
  "Ultra",
  "Classic",
  "Pro",
  "Essential",
  "Advanced",
  "Smart",
  "Eco",
  "Vintage",
];

const NOUNS = [
  "Widget",
  "Gadget",
  "Tool",
  "Device",
  "Kit",
  "Set",
  "Bundle",
  "Pack",
  "System",
  "Module",
];

function randomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function generateProductName(i) {
  return `${randomItem(ADJECTIVES)} ${randomItem(NOUNS)} ${i + 1}`;
}

function randomPrice() {
  // Price between $0.99 and $999.99
  return (Math.random() * 999 + 0.99).toFixed(2);
}

function randomDate(start, end) {
  return new Date(
    start.getTime() + Math.random() * (end.getTime() - start.getTime())
  );
}

async function createSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS products (
      id          BIGSERIAL PRIMARY KEY,
      name        TEXT NOT NULL,
      category    TEXT NOT NULL,
      price       NUMERIC(10, 2) NOT NULL,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Composite index for the core query pattern:
  // "newest first, optionally filtered by category"
  // Using (created_at DESC, id DESC) ensures stable cursor pagination even
  // when two products share the same created_at timestamp.
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_products_created_at_id
      ON products (created_at DESC, id DESC);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_products_category_created_at_id
      ON products (category, created_at DESC, id DESC);
  `);

  console.log("Schema ready.");
}

async function seedProducts(total = 200_000, batchSize = 10_000) {
  const now = new Date();
  const oneYearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);

  let inserted = 0;

  while (inserted < total) {
    const count = Math.min(batchSize, total - inserted);

    // Build arrays for each column (unnest takes parallel arrays)
    const names = [];
    const categories = [];
    const prices = [];
    const createdAts = [];
    const updatedAts = [];

    for (let i = 0; i < count; i++) {
      const created = randomDate(oneYearAgo, now);
      // updated_at is same as or slightly after created_at
      const updated = new Date(
        created.getTime() + Math.random() * 7 * 24 * 60 * 60 * 1000
      );

      names.push(generateProductName(inserted + i));
      categories.push(randomItem(CATEGORIES));
      prices.push(randomPrice());
      createdAts.push(created.toISOString());
      updatedAts.push(updated.toISOString());
    }

    // Single SQL call — PostgreSQL expands the arrays into rows internally
    await pool.query(
      `
      INSERT INTO products (name, category, price, created_at, updated_at)
      SELECT * FROM unnest(
        $1::text[],
        $2::text[],
        $3::numeric[],
        $4::timestamptz[],
        $5::timestamptz[]
      )
    `,
      [names, categories, prices, createdAts, updatedAts]
    );

    inserted += count;
    console.log(`Inserted ${inserted} / ${total}`);
  }
}

async function main() {
  try {
    console.log("Connecting to database…");
    await pool.query("SELECT 1"); // sanity check

    console.log("Creating schema…");
    await createSchema();

    const { rows } = await pool.query("SELECT COUNT(*) FROM products");
    if (parseInt(rows[0].count) > 0) {
      console.log(
        `Products table already has ${rows[0].count} rows. Skipping seed.`
      );
      console.log(
        "Delete rows first if you want to re-seed: DELETE FROM products;"
      );
    } else {
      console.log("Seeding 200,000 products…");
      const t0 = Date.now();
      await seedProducts(200_000, 10_000);
      console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
