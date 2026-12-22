'use strict';

const db = require('../backend/db');
const authService = require('../backend/services/authService');

async function main() {
  try {
    console.log('[db:init] Ensuring database, schema, and seed data...');
    await db.ensureDatabaseExists();

    const admin = await authService.bootstrapAdmin();
    if (admin) {
      console.log(`[db:init] Admin user verified: ${admin.email} (id=${admin.id})`);
    } else {
      console.log('[db:init] No ADMIN_EMAIL / ADMIN_PASSWORD set; skipped admin bootstrap.');
    }

    console.log('[db:init] Database initialization complete.');
  } catch (err) {
    console.error('[db:init] Failed:', err.message);
    process.exitCode = 1;
  } finally {
    await db.closePool();
  }
}

main();
