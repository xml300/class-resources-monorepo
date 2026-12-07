import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const drizzleDir = path.resolve(__dirname, "../../drizzle");

const INCREMENTAL_MIGRATIONS = [
  "0001_scheduled_projects_passwords.sql",
  "0002_nullable_resource_url.sql",
  "0003_resource_language_filename.sql",
  "0004_drive_sync_metadata.sql",
  "0005_code_folders_and_github.sql",
];

async function migrate() {
  console.log("Running database migration against DATABASE_URL...");

  const { rows } = await pool.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'days'
    ) AS "exists";
  `);

  if (!rows[0]?.exists) {
    const initialPath = path.join(drizzleDir, "0000_volatile_spitfire.sql");
    if (fs.existsSync(initialPath)) {
      console.log("Applying 0000_volatile_spitfire.sql...");
      await pool.query(fs.readFileSync(initialPath, "utf8").replace(/--> statement-breakpoint/g, ""));
    }
  }

  for (const filename of INCREMENTAL_MIGRATIONS) {
    console.log(`Applying ${filename}...`);
    await pool.query(fs.readFileSync(path.join(drizzleDir, filename), "utf8"));
  }

  console.log("Database migration completed successfully.");
}

migrate()
  .catch((err) => {
    console.error("Migration failed:", err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
