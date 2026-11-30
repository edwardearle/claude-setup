---
name: status
description: "Rebuild the status page for the work in this worktree and say, in three lines, what the goal is, where the work stands and what needs the user. Use when the user asks where things are, what the status is, what is left, or what needs them, and at the hand-overs of /flow:pickup, /flow:spec, /flow:plan and /flow:implement. Invoke manually: /flow:status [issue number]"
argument-hint: "[issue number]"
---

# Status

Issue: $ARGUMENTS

Long work is hard to follow from the conversation alone. The status page is a single HTML file in the worktree, `.flow/status.html`, built from what is already recorded: the issue tree and design section on GitHub, the plan and specs on the branch, the pull requests, the branch and the worktrees. Nothing on it is maintained by hand, so it is only as stale as its last rebuild, and it says when that was.

## Refresh

Run from the worktree:

```
node "${CLAUDE_PLUGIN_ROOT}/status/status.mjs"
```

Add `--issue <N>` when the user gave an issue number above, or when the branch name does not start with one and the plan names none. The script prints three lines and a link to the page section that matters now, writes the page, and adds `.flow/` to the clone's `.git/info/exclude`, so the page is never committed. It reads GitHub through `gh`; if `gh` is missing or signed out it still writes the page from the local state and prints a warning, which you repeat.

If `node` is not on PATH, say so and stop. Do not install it.

## Report

Give the user the three lines as the script printed them, then its link as a markdown link, e.g. `[status page](.flow/status.html#plan-phase-2-green)`. Use the printed link as it is, except straight after a plan is written, when `.flow/status.html#plan` shows the whole plan.

Write the three lines in the user's terms. If you add anything, it is what the user needs to decide or do, never a restatement of the page. Do not paste the plan or the page into the conversation.

## What the page reads

The page is only as good as the records. These conventions, set by the flow skills that write each record, are what it keys on:

- The design section's `Goal:` line: the outcome in a sentence a user would recognise. Without it the page uses the top issue's title.
- The plan header's `Issue: #<N> (slice <k>)` and `Branch:` lines, which tie a plan to its issue, slice and worktree.
- The plan's `## State` block: `Current phase:` (a number, with `, at its gate` while a gate waits), and `Needs you:`, which names anything only the user can do beyond approving a gate, or `nothing`.
- Plan tasks that only the user can do start with `owner:`. Unticked ones in the current phase appear under "Needs you".

When a record is missing one of these, the page guesses. Fix the record, not the page.
