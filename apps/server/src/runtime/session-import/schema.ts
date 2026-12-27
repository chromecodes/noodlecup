import { z } from "zod";
import { IMPORT_SOURCES } from "./types.js";

/** Query validation for `GET /api/sessions/import/scan`. */
export const SessionImportScanQuerySchema = z.object({
  source: z.enum(["all", ...IMPORT_SOURCES]).optional().default("all"),
  limit: z.coerce.number().int().min(1).max(2000).optional().default(200),
});
export type SessionImportScanQuery = z.infer<typeof SessionImportScanQuerySchema>;

/** Query validation for `GET /api/sessions/import/preview`. */
export const SessionImportPreviewQuerySchema = z.object({
  source: z.enum(IMPORT_SOURCES),
  id: z.string().min(1).max(512),
});
export type SessionImportPreviewQuery = z.infer<typeof SessionImportPreviewQuerySchema>;

/** Body validation for `POST /api/sessions/import`. */
export const SessionImportInputSchema = z.object({
  items: z
    .array(
      z.object({
        source: z.enum(IMPORT_SOURCES),
        id: z.string().min(1).max(512),
      }),
    )
    .min(1)
    .max(500),
  projectId: z.string().nullable().optional(),
  profileId: z.string().nullable().optional(),
  /** Recursively clone descendant subagent/child threads (default true). */
  includeSubagents: z.boolean().optional().default(true),
  /** Fork mode: leave harnessSessionId null so next user turn starts a live session with handoff summary (default true). */
  forkMode: z.boolean().optional().default(true),
});
export type SessionImportInput = z.infer<typeof SessionImportInputSchema>;
