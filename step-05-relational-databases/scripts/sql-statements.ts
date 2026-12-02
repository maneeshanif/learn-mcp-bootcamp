/**
 * Splits a .sql file into single statements. A statement that takes parameters
 * ($1) must be sent on its own, so a file with several of them is cut up first.
 * Comment lines are dropped. This is enough for our seed file; it is not a
 * general SQL parser (it would cut a ";" inside a string).
 */
export function splitStatements(sql: string): string[] {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(/;\s*\n/)
    .map((statement) => statement.trim())
    .filter(Boolean);
}
