import { z } from 'zod';

const text = z.string().trim().min(1).max(12000);
const ids = z.array(z.string().min(1)).min(1);
export const RemediationPlanSchema = z.object({
  verification: z.array(z.object({ findingIds: ids, command: text, expected: text }).strict()).min(1),
  changes: z.array(z.object({
    id: text, findingIds: ids, filePath: text, createFile: z.boolean(), lineNumber: z.number().int().min(1), lineSide: z.enum(['old', 'new']),
    what: text, how: text, expected: text, dependsOn: z.array(z.string().min(1)),
  }).strict()).min(1),
  validation: z.array(z.object({ findingIds: ids, command: text, expected: text, divergence: text }).strict()).min(1),
}).strict();

export type StructuredRemediationPlan = z.infer<typeof RemediationPlanSchema>;
export const REMEDIATION_JSON_SCHEMA = z.toJSONSchema(RemediationPlanSchema);
