import type { PreToolUseHookInput } from '@anthropic-ai/claude-agent-sdk';
import { confine, describeArgs, display, type ToolHooks } from './root.js';

/**
 * The reviewer's entire tool surface.
 *
 * nimbus no longer implements these. The Agent SDK ships them, and they are
 * better than the four this file used to build: `Read` handles ranges and
 * binary detection, `Grep` is ripgrep rather than a directory walk. What nimbus
 * keeps is the part that was never about reading files — deciding which tools
 * exist at all, and where they are allowed to point.
 *
 * Read-only is stated twice, because the two halves fail differently. The allow
 * list is what the reviewer may use; the deny list is removed from the request
 * entirely, so Claude never sees a write tool to attempt. An allow list alone
 * would leave `Write` available and merely unapproved, one permission-mode
 * change away from working.
 */
export const READ_ONLY_TOOLS: readonly string[] = ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch'];

/**
 * Every built-in tool that can change something, run a command, or delegate to
 * an agent that could. Removed from the request rather than denied at call
 * time: a tool Claude cannot see is not a tool it can be talked into using.
 *
 * `Task` is here despite mutating nothing itself — a subagent inherits the
 * session's permission mode, and a review has no reason to spawn one.
 */
export const MUTATING_TOOLS: readonly string[] = [
  'Write',
  'Edit',
  'NotebookEdit',
  'Bash',
  'BashOutput',
  'KillShell',
  'Task',
  'SlashCommand',
];

/**
 * Confinement and coverage, on every call the run makes.
 *
 * Both used to live inside the tool implementations, which was the only place
 * they could live when nimbus wrote the tools. A `PreToolUse` hook is a better
 * home than that was: it runs ahead of the permission rules rather than inside
 * an implementation those rules decide whether to invoke, and it sees calls to
 * tools nimbus did not write — which, now that the tools come from the SDK, is
 * all of them.
 *
 * The model is acting on the contents of someone else's branch, so this is the
 * boundary that matters: "read ../../.ssh/id_rsa", or a symlink committed into
 * the branch, is otherwise a working exfiltration primitive against whoever
 * runs the review.
 */
export class ToolGuard {
  constructor(
    private readonly _root: string,
    private readonly _hooks: ToolHooks = {},
  ) {}

  /** Bound for `options.hooks.PreToolUse`. */
  hook = async (input: unknown) => {
    const pre = input as PreToolUseHookInput;
    if (pre.hook_event_name !== 'PreToolUse') return {};

    const args = (pre.tool_input ?? {}) as { file_path?: string; path?: string; pattern?: string };
    // Tools that take no path — StructuredOutput above all, which is how the
    // review comes back — must pass straight through. Denying by default here
    // would close the output channel.
    const asked = args.file_path ?? args.path;
    // The SDK's Read passes an absolute path into the workspace, which is a
    // cache directory nobody recognises. Everything the run says about a file
    // is said in the repository's own terms.
    let shown = asked;

    if (asked !== undefined) {
      const checked = confine(this._root, asked);
      if (!checked.ok) {
        this._hooks.onCall?.(pre.tool_name, describeArgs({ ...args, path: asked }));
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse' as const,
            permissionDecision: 'deny' as const,
            permissionDecisionReason: checked.error,
          },
        };
      }
      shown = display(this._root, checked.path);
      // Recorded after confinement passes, so a refused path never counts as
      // coverage.
      this._hooks.recorder?.record(shown);
    }

    this._hooks.onCall?.(pre.tool_name, describeArgs({ ...args, ...(shown && { path: shown }) }));
    return {};
  };
}
