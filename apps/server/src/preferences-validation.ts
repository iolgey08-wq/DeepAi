import { z } from "zod";

export const preferenceSchema = z.object({
  theme: z.enum(["dark", "light"]),
  pinnedConversationIds: z.array(z.string().uuid()).max(1000).optional()
});
