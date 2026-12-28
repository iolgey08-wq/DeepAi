import { createHash } from "node:crypto";

export function createWebOwnerKey(accountId: string | null, ownerId: string | null, fallbackKey: string): string {
  const source = accountId ? "account:" + accountId : ownerId ?? fallbackKey;
  return createHash("sha256").update(source).digest("hex").slice(0, 24);
}
