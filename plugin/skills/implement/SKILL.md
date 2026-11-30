---
name: implement
description: "Execute an approved plan at plans/<slug>.md phase by phase: tests first, gate at each phase, commit on confirmation, keep the plan's checkboxes and state current. Use to start or resume implementation. Invoke manually: /flow:implement <slug>"
argument-hint: "<plan slug or path>"
disable-model-invocation: true
---

# Implement a plan

Plan: $ARGUMENTS

## Entry

1. Read the plan and every spec it names. Read the project `CLAUDE.md` for the test and lint commands.
2. Work out where you are from the checkboxes and the `## State` block, and from `git log` and `git status` if the plan is stale. **State the entry phase in one line before doing anything else** so the user can correct you, opening with the issue's goal so a resumed session starts from the outcome, not the task list.
3. Confirm you are on the plan's branch. If it is checked out in another worktree (`git worktree list`), move into that one with `EnterWorktree`. If it has no worktree, or does not exist, ask before creating what is missing as the source-control rules set out.

## Each phase

1. Do the tasks in order, ticking each checkbox in the plan file as it completes.
2. **Red before green.** In a test phase, run the new tests and confirm they fail for the reason the scenario describes, not because of a typo or a missing import. In a code phase, write no line of implementation that a failing test does not demand.
3. Route the work as the plan suggests. Bulk mechanical phases go to the executor role, escalated where the plan leaves decisions open, with a self-contained brief: the spec text, the failing tests, the files to touch, the command that must go green. Judgement stays in this session. Codex is for the review, not the typing.
4. Run the tests relevant to the phase as you go, and the full suite plus lint at the gate.
5. **Gate.** Set `Current phase:` to `<N>, at its gate` and `Needs you:` to anything only the user must do besides approving, or `nothing`. Refresh the status page (`node "${CLAUDE_PLUGIN_ROOT}/status/status.mjs"`, as `/flow:status` describes) and give its three lines and link, then use `AskUserQuestion` with two options: commit and continue to the next phase, or stay in this phase. On the first, move `## State` on to the next phase (number, gates passed, `Needs you:`) before committing, so the commit never carries a stale gate. Commit only on the first. Stage paths by name. Commit body names the specs.
6. If you learn the spec is wrong, stop. Record it under `## Deviations`, and ask whether to amend the spec with `/flow:spec` before continuing. Do not quietly build something the spec does not describe.

## Finishing

- In the Document phase, set each spec's `status: implemented` once every scenario has a passing test that references it; confirm with the `flow:spec-checker` agent. Then run `/flow:guide` for the areas the plan names, so each guide describes the behaviour as built, including anything that changed on the way. Commit at its gate before the review, because the reviewers read committed history.
- The Verify phase runs `/flow:review`, whose documentation check covers the README, everything it links, and the guides of the areas changed. Address blockers and stale documentation before the final commit; list anything deliberately left.
- Delete the plan file in the final commit. Say so; git history keeps it.
- Report: commits made, tests added (count and the scenarios they cover), anything not done and why. Refresh the status page last, so it shows the slice as built and what comes next.

## If tests cannot run here

Say so explicitly, give the exact commands, and wait for the user to confirm the result before passing a gate. Never assume green.
