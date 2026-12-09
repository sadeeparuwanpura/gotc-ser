import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../config/db';
import { migrateThreadColour } from './cr01-thread-colour';

/**
 *   npm run migrate:cr01 -- --dry-run     reports what would change; writes nothing
 *   npm run migrate:cr01                  writes the migration
 *
 * See NOTES.md §CR-GOTC-01 for the deploy procedure this is a step of.
 */
async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  await connectDatabase();

  const report = await migrateThreadColour({ dryRun });

  process.stdout.write(
    [
      '',
      dryRun
        ? 'CR-GOTC-01 thread colour migration — dry run, nothing written.'
        : 'CR-GOTC-01 thread colour migration complete.',
      `  ${report.groups} thread groups · ${report.merged} duplicate thread${report.merged === 1 ? '' : 's'} merged away`,
      `  ${report.operationsUpdated} operation${report.operationsUpdated === 1 ? '' : 's'} updated with a colour code`,
      report.priceConflicts.length === 0
        ? '  No unit-price conflicts.'
        : `  ${report.priceConflicts.length} group(s) kept the survivor's unit price over a different one — review:`,
      ...report.priceConflicts.map(
        (conflict) =>
          `    ${conflict.ticket} ${conflict.brand} · ${conflict.composition} · ${conflict.coneYieldM.toLocaleString('en-US')} m — prices ${conflict.prices.join(', ')}`
      ),
      ''
    ].join('\n')
  );

  await disconnectDatabase();
}

main().catch(async (error: unknown) => {
  process.stderr.write(`\nMigration failed: ${error instanceof Error ? error.message : String(error)}\n\n`);
  if (mongoose.connection.readyState !== 0) {
    await disconnectDatabase();
  }
  process.exit(1);
});
