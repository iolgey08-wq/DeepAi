export interface TransactionClient {
  query(sql: string, values?: unknown[]): Promise<unknown>;
  release(): void;
}

/**
 * Run a group of database statements atomically and always return the
 * checked-out client to the pool, including when BEGIN or ROLLBACK fails.
 */
export async function withTransaction<T>(
  client: TransactionClient,
  operation: () => Promise<T>
): Promise<T> {
  try {
    await client.query("BEGIN");
    const result = await operation();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
