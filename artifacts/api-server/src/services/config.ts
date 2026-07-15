import { db, botConfigTable, type BotConfigRow } from "@workspace/db";

export async function getBotConfig(): Promise<BotConfigRow> {
  const rows = await db.select().from(botConfigTable).limit(1);
  if (rows.length > 0) return rows[0]!;
  const inserted = await db
    .insert(botConfigTable)
    .values({ id: 1 })
    .onConflictDoNothing()
    .returning();
  if (inserted.length > 0) return inserted[0]!;
  const again = await db.select().from(botConfigTable).limit(1);
  return again[0]!;
}
