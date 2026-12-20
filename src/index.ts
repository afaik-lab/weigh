// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Library entry point.
 *
 *   import { loadConfig, runAgent } from '@afaik-lab/weigh';
 *
 *   const config = loadConfig({ maxSteps: 10 });
 *   const { text } = await runAgent(config, 'What is in this repo?');
 */
export { runAgent, runAgentWithRetry } from './agent.js';
export type { AgentEvent, ChatMessage } from './agent.js';
export { loadConfig } from './config.js';
export { paths, weighHome, ensureDir } from './paths.js';
export { loadWeighEnv, parseEnvFile, loadConfigDetailed } from './config.js';
export type { LoadResult } from './config.js';
export { SETTINGS, OWNED_ENV_KEYS, isOwnedEnvKey } from './settings.js';
export type { Setting } from './settings.js';
export { runConfigCommand, isConfigVerb } from './config-cli.js';
export { runDoctor } from './doctor.js';
export type { Check } from './doctor.js';
export type { Source, Resolved } from './config.js';
export type { AgentConfig } from './config.js';
export type { RunOptions } from './agent.js';
export { READ_ONLY_TOOLS, WITHHELD_TOOLS, ToolGuard } from './tools/index.js';
export { confine, display, describeArgs } from './tools/root.js';
export type { ToolHooks, PathRecorder, Confined } from './tools/root.js';
export { harnessOptions } from './harness.js';
export type { HarnessRequest } from './harness.js';
export { resolveTarget } from './target.js';
export { MODELS, FLOATING, ModelCatalogue, resolveModel, describeModels, refreshCatalogue, isStale, STALE_AFTER_MS } from './models.js';
export type { ModelOption, ModelRow } from './models.js';
export { runModelsCommand } from './models-cli.js';
export type { Target } from './target.js';
export {
  SEVERITIES,
  SEVERITY_ORDER,
  VERDICTS,
  Verdict,
  CATEGORIES,
  reportedFindingSchema,
  reviewOutputSchema,
  DECISIONS,
  GROUNDS,
  rulingSchema,
  refuteOutputSchema,
  strictJsonSchema,
  evidenceSchema,
  CodeAnchor,
  Finding,
  FindingSet,
  WorkspaceFiles,
  StaticFiles,
} from './findings.js';
export type {
  ReportedFinding,
  ReviewOutput,
  Suppression,
  SuppressionJson,
  Evidence,
  Severity,
  VerdictLevel,
  Category,
  Decision,
  Ground,
  Ruling,
  RefuteOutput,
  FileSource,
} from './findings.js';
export { readProfile } from './profile.js';
export type { RepoProfile } from './profile.js';
export { buildContext, renderContext } from './context.js';
export type { ReviewContext, ContextFile, ContextInput } from './context.js';
export { ReviewCommand, runReviewCommand } from './review-cli.js';
export { Reviewer, CoverageLedger, ReviewOutputParser } from './reviewer.js';
export { RECORD_VERSION, ReviewRecord, ReviewStore, StoredReview, reviewRecordSchema } from './record/index.js';
export type { ReviewRecordJson, RunNotes } from './record/index.js';
export { RECONCILED, Outcome, Reconciliation, outcomeSchema, reconciledSchema } from './reconcile/index.js';
export type { OutcomeJson, ReconciledJson, ReconciledStatus } from './reconcile/index.js';
export { RefuteBrief, RefuteOutcome, Refuter, RulingSet } from './refute.js';
export { Ceilings } from './ceilings.js';
export { Spend } from './usage.js';
export type { ReviewUsage, MessageSpend } from './usage.js';
export type { StoppedReason } from './ceilings.js';
export type { RefuteResult, RefuteRunOptions } from './refute.js';
export type { ReviewResult, ReviewRunOptions } from './reviewer.js';
export type { ReviewEvent } from './events.js';
export type { ReviewOptions } from './review-cli.js';
export { writeOut } from './stdout.js';
export {
  FORMAT_NAMES,
  FooterRows,
  Formats,
  JsonFormat,
  MarkdownFormat,
  MarkdownText,
  Palette,
  PlainLocator,
  ReconciledView,
  ReviewRenderer,
  ReviewView,
  RunDetails,
  TextFormat,
  wrap,
  packSegments,
  ellipsise,
} from './format/index.js';
export type {
  CoverageFiles,
  FormatName,
  Locator,
  MarkdownSection,
  MarkdownSectionKind,
  ReconciledLine,
  ReviewFormat,
  RunDetailRow,
  RunFooter,
} from './format/index.js';
export { ProgressReporter } from './progress.js';
export type { ProgressOptions } from './progress.js';
export { collectDiff, defaultBase, workingState } from './diff.js';
export type { Diff, DiffRequest, ChangedFile, Hunk, FileStatus, WorkingState } from './diff.js';
export { createWorkspace } from './workspace.js';
export type { Workspace, WorkspaceMode, WorkspaceRequest } from './workspace.js';
export {
  initSessionDir,
  loadSession,
  saveMessage,
  listSessions,
  newSessionPath,
  sessionId,
  summarizeSessions,
  pruneSessions,
} from './session.js';
export type { SessionSummary } from './session.js';

export {
  KINDS,
  SOURCES,
  Claim,
  Knowledge,
  KnowledgeBlock,
  Recall,
  Recalled,
  RecalledClaim,
  claimInputSchema,
  claimMetadataSchema,
} from './knowledge/index.js';
export type {
  ChangeUnderReview,
  ClaimInput,
  ClaimMetadata,
  ClaimSource,
  Kind,
  Mechanism,
  RecallLimits,
} from './knowledge/index.js';
export { isContextVerb, runContextCommand, CONTEXT_VERBS } from './context-cli.js';
export type { ContextCommandOptions, ContextVerb } from './context-cli.js';

// What a human said about a finding
export {
  CORRECTION_LABELS,
  CORRECTION_VERSION,
  LABEL_RULES,
  Correction,
  CorrectionSet,
  Corrections,
  FollowUp,
  Promotion,
  correctionSchema,
} from './corrections/index.js';
export type { Attribution, CorrectionInput, CorrectionJson, CorrectionLabel, FindingRef, LabelRule } from './corrections/index.js';
export { FollowUpCommand, runFollowUpCommand } from './follow-up-cli.js';
export type { FollowUpOptions } from './follow-up-cli.js';
export { isCorrectionVerb, runCorrectionsCommand, CORRECTION_VERBS } from './corrections-cli.js';
export type { CorrectionCommandOptions, CorrectionVerb } from './corrections-cli.js';
export { repoSlug } from './target.js';
export { Scope } from './memory/scope.js';

// Memory
export {
  createMemoryStore,
  resolveScope,
  recall,
  capture,
  formatMemories,
  NullMemoryStore,
  PlatformMemoryStore,
  OssMemoryStore,
} from './memory/index.js';
export type {
  MemoryStore,
  MemoryScope,
  MemoryRecord,
  MemoryMessage,
  MemoryBackend,
  AddOptions,
  SearchOptions,
  ListOptions,
} from './memory/index.js';
export type { MemorySettings, MemoryBackendName } from './config.js';
