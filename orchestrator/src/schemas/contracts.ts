import { z } from 'zod';

export const TaskDefinitionSchema = z.object({
  taskId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
  milestoneKey: z.string().min(1).max(64).optional(),
  title: z.string().min(1).max(200),
  description: z.string().min(1),
  implementationPrompt: z.string().min(1),
  dependencies: z.array(z.string().min(1)).default([]),
  parallelizable: z.boolean().default(true),
  priority: z.number().int().min(1).max(1000).default(100),
  estimatedComplexity: z.enum(['low', 'medium', 'high']).default('medium'),
  codexModel: z.string().max(100).optional().nullable(),
  codexEffort: z.enum(['low', 'medium', 'high']).optional().nullable(),
  reviewModel: z.string().max(100).optional().nullable(),
  reviewEffort: z.enum(['low', 'medium', 'high']).optional().nullable(),
  allowedFiles: z.array(z.string().min(1)).default([]),
  acceptanceCriteria: z.array(z.string().min(1)).min(1),
  verificationCommands: z.array(z.string().min(1)).default([]),
  requiresHumanApproval: z.boolean().default(false),
  executor: z.enum(['codex', 'human']).default('codex'),
  humanChecklist: z.array(z.string().min(1)).default([]),
});

export type TaskDefinition = z.infer<typeof TaskDefinitionSchema>;

export const MilestoneItemSchema = z.object({
  milestoneKey: z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/),
  title: z.string().min(1).max(200),
  description: z.string().default(''),
  status: z.enum(['completed', 'in_progress', 'pending']).default('pending'),
  dependencies: z.array(z.string().min(1)).default([]),
  parallelizable: z.boolean().default(true),
  estimatedScope: z.array(z.string().min(1)).default([]),
  sourceDoc: z.string().default(''),
});

export type MilestoneItem = z.infer<typeof MilestoneItemSchema>;

export const RoadmapOutputSchema = z.object({
  summary: z.string().min(1),
  detectedFiles: z.array(z.string()).default([]),
  milestones: z.array(MilestoneItemSchema).min(1),
});

export type RoadmapOutput = z.infer<typeof RoadmapOutputSchema>;

export const ROADMAP_JSON_SCHEMA = {
  type: 'object',
  required: ['summary', 'detectedFiles', 'milestones'],
  properties: {
    summary: { type: 'string' },
    detectedFiles: { type: 'array', items: { type: 'string' } },
    milestones: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: [
          'milestoneKey',
          'title',
          'description',
          'status',
          'dependencies',
          'parallelizable',
          'estimatedScope',
          'sourceDoc',
        ],
        properties: {
          milestoneKey: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          status: { type: 'string', enum: ['completed', 'in_progress', 'pending'] },
          dependencies: { type: 'array', items: { type: 'string' } },
          parallelizable: { type: 'boolean' },
          estimatedScope: { type: 'array', items: { type: 'string' } },
          sourceDoc: { type: 'string' },
        },
      },
    },
  },
};

export const PlanOutputSchema = z.object({
  milestone: z.string().min(1).max(200),
  summary: z.string().min(1),
  tasks: z.array(TaskDefinitionSchema).min(1),
});

export type PlanOutput = z.infer<typeof PlanOutputSchema>;

export const ReviewIssueSchema = z.object({
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  file: z.string().default(''),
  description: z.string().min(1),
});

export const ReviewOutputSchema = z.object({
  taskId: z.string().min(1),
  status: z.enum(['approved', 'rejected', 'blocked', 'human_review_required']),
  summary: z.string().min(1),
  issues: z.array(ReviewIssueSchema).default([]),
  fixPrompt: z.string().optional().default(''),
  requiresHumanIntervention: z.boolean().default(false),
});

export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;

export const DocsUpdateOutputSchema = z.object({
  updatedFiles: z.array(z.string()).default([]),
  summary: z.string().min(1),
  matchesImplementation: z.boolean().default(true),
});

export type DocsUpdateOutput = z.infer<typeof DocsUpdateOutputSchema>;

// JSON Schemas passed directly to Claude CLI `--json-schema`
export const PLAN_JSON_SCHEMA = {
  type: 'object',
  required: ['milestone', 'summary', 'tasks'],
  properties: {
    milestone: { type: 'string' },
    summary: { type: 'string' },
    tasks: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        required: [
          'taskId',
          'title',
          'description',
          'implementationPrompt',
          'dependencies',
          'parallelizable',
          'priority',
          'estimatedComplexity',
          'allowedFiles',
          'acceptanceCriteria',
          'verificationCommands',
          'requiresHumanApproval',
        ],
        properties: {
          taskId: { type: 'string' },
          milestoneKey: { type: 'string' },
          title: { type: 'string' },
          description: { type: 'string' },
          implementationPrompt: { type: 'string' },
          dependencies: { type: 'array', items: { type: 'string' } },
          parallelizable: { type: 'boolean' },
          priority: { type: 'integer' },
          estimatedComplexity: { type: 'string', enum: ['low', 'medium', 'high'] },
          codexModel: { type: 'string' },
          codexEffort: { type: 'string', enum: ['low', 'medium', 'high'] },
          reviewModel: { type: 'string' },
          reviewEffort: { type: 'string', enum: ['low', 'medium', 'high'] },
          allowedFiles: { type: 'array', items: { type: 'string' } },
          acceptanceCriteria: { type: 'array', items: { type: 'string' } },
          verificationCommands: { type: 'array', items: { type: 'string' } },
          requiresHumanApproval: { type: 'boolean' },
          executor: { type: 'string', enum: ['codex', 'human'] },
          humanChecklist: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
};

export const REVIEW_JSON_SCHEMA = {
  type: 'object',
  required: ['taskId', 'status', 'summary', 'issues', 'fixPrompt', 'requiresHumanIntervention'],
  properties: {
    taskId: { type: 'string' },
    status: { type: 'string', enum: ['approved', 'rejected', 'blocked', 'human_review_required'] },
    summary: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'description'],
        properties: {
          severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
          file: { type: 'string' },
          description: { type: 'string' },
        },
      },
    },
    fixPrompt: { type: 'string' },
    requiresHumanIntervention: { type: 'boolean' },
  },
};

export const DOCS_UPDATE_JSON_SCHEMA = {
  type: 'object',
  required: ['updatedFiles', 'summary', 'matchesImplementation'],
  properties: {
    updatedFiles: { type: 'array', items: { type: 'string' } },
    summary: { type: 'string' },
    matchesImplementation: { type: 'boolean' },
  },
};

export const GitPolicySchema = z.object({
  autoCommit: z.boolean().default(true),
  autoPush: z.boolean().default(true),
  featureBranchPrefix: z.string().min(1).max(40).default('task/'),
  commitConvention: z.enum(['conventional', 'simple']).default('conventional'),
  mergeStrategy: z.enum(['no-ff', 'ff-only', 'squash']).default('no-ff'),
  allowMainPush: z.boolean().default(false),
  requireHumanApprovalForMerge: z.boolean().default(false),
});

export type GitPolicy = z.infer<typeof GitPolicySchema>;

export const CreateProjectSchema = z.object({
  name: z.string().min(1).max(120),
  slug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/)
    .optional(),
  description: z.string().max(2000).optional().default(''),
  repoPath: z.string().min(1),
  devBranch: z.string().min(1).max(100).optional().default('develop'),
  defaultBranch: z.string().min(1).max(100).optional().default('main'),
  claudeModel: z.string().max(100).optional().nullable(),
  claudeDocsModel: z.string().max(100).optional().nullable(),
  codexModel: z.string().max(100).optional().nullable(),
  claudeEffort: z.enum(['low', 'medium', 'high']).optional().default('medium'),
  claudeDocsEffort: z.enum(['low', 'medium', 'high']).optional().default('low'),
  codexEffort: z.enum(['low', 'medium', 'high']).optional().default('medium'),
  maxConcurrentWorkers: z.number().int().min(1).max(16).optional().default(2),
  maxReviewAttempts: z.number().int().min(1).max(20).optional().default(5),
  verificationCommands: z.array(z.string()).optional().default([]),
  allowedCommandPrefixes: z.array(z.string()).optional(),
  gitPolicy: GitPolicySchema.optional(),
  docsPaths: z.array(z.string()).optional(),
  autoApproveTaskGates: z.boolean().optional().default(true),
  responseLanguage: z.string().min(2).max(40).optional().default('auto'),
  architectProvider: z.string().regex(/^(claude|codex|gemini|antigravity|opencode|custom_[a-z0-9_-]+)$/).optional(),
  implementerProvider: z.string().regex(/^(claude|codex|gemini|antigravity|opencode|custom_[a-z0-9_-]+)$/).optional(),
  reviewerProvider: z.string().regex(/^(claude|codex|gemini|antigravity|opencode|custom_[a-z0-9_-]+)$/).optional(),
  docsProvider: z.string().regex(/^(claude|codex|gemini|antigravity|opencode|custom_[a-z0-9_-]+)$/).optional(),
  architectModel: z.string().max(120).optional().nullable(),
  implementerModel: z.string().max(120).optional().nullable(),
  reviewerModel: z.string().max(120).optional().nullable(),
  docsModel: z.string().max(120).optional().nullable(),
  budgetLimitUsd: z.number().min(0).nullable().optional(),
  budgetCheckpointUsd: z.number().min(0).nullable().optional(),
  initializeGitIfMissing: z.boolean().optional().default(false),
});

export type CreateProjectInput = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = CreateProjectSchema.partial().omit({
  repoPath: true,
  initializeGitIfMissing: true,
});

export const UpdateTaskSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().min(1).optional(),
  implementationPrompt: z.string().min(1).optional(),
  dependencies: z.array(z.string()).optional(),
  parallelizable: z.boolean().optional(),
  priority: z.number().int().min(1).max(1000).optional(),
  allowedFiles: z.array(z.string()).optional(),
  acceptanceCriteria: z.array(z.string()).optional(),
  verificationCommands: z.array(z.string()).optional(),
  requiresHumanApproval: z.boolean().optional(),
  maxReviewAttempts: z.number().int().min(1).max(20).nullable().optional(),
  codexModel: z.string().max(100).nullable().optional(),
  codexEffort: z.enum(['low', 'medium', 'high']).nullable().optional(),
  reviewModel: z.string().max(100).nullable().optional(),
  reviewEffort: z.enum(['low', 'medium', 'high']).nullable().optional(),
});
