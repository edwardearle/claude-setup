#!/usr/bin/env node
// Builds a status page for the flow work in the current worktree.
// Usage: node status.mjs [--repo <dir>] [--issue <n>] [--out <file>] [--json <file>] [--from-json <file>]

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ISSUE_FIELDS = 'number title state stateReason url body repository { nameWithOwner } subIssuesSummary { total completed percentCompleted }';

const VALUE_OPTIONS = new Set(['repo', 'issue', 'out', 'json', 'from-json']);

try {
  main(parseArgs(process.argv.slice(2)));
} catch (error) {
  console.error(`flow status: ${error.message}`);
  process.exit(1);
}

function main(args) {
  if (args['from-json'] && !args.out) throw new Error('--from-json needs --out');
  const data = args['from-json']
    ? JSON.parse(readFileSync(args['from-json'], 'utf8'))
    : gather(resolve(args.repo ?? process.cwd()), args.issue ? Number(args.issue) : undefined);
  data.orientation = orientation(data);
  if (args.json) writeFileSync(args.json, JSON.stringify(data, null, 2));

  const out = args.out ?? join(data.repo.root, '.flow', 'status.html');
  if (!args.out) ignoreFlowFolder(data.repo.root);
  mkdirSync(dirname(out), { recursive: true });
  const template = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'template.html'), 'utf8');
  writeFileSync(out, template.replace('/*STATUS_DATA*/null', () => JSON.stringify(data).replace(/</g, '\\u003c')));

  for (const warning of data.warnings ?? []) console.error(`warning: ${warning}`);
  console.log(summary(data.orientation, relative(process.cwd(), out).replace(/\\/g, '/')));
}

function parseArgs(argv) {
  const result = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !VALUE_OPTIONS.has(name)) throw new Error(`unknown option ${argv[i]}`);
    const value = argv[++i];
    if (value == null || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    result[name] = value;
  }
  return result;
}

function run(cmd, cmdArgs, cwd) {
  return execFileSync(cmd, cmdArgs, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024 }).trimEnd();
}

function tryRun(cmd, cmdArgs, cwd) {
  try { return run(cmd, cmdArgs, cwd); } catch { return null; }
}

function ignoreFlowFolder(root) {
  const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], root);
  const exclude = join(common, 'info', 'exclude');
  mkdirSync(dirname(exclude), { recursive: true });
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (!current.split(/\r?\n/).includes('.flow/')) appendFileSync(exclude, `${current.endsWith('\n') || !current ? '' : '\n'}.flow/\n`);
}

function gather(cwd, issueArg) {
  const warnings = [];
  const root = run('git', ['rev-parse', '--show-toplevel'], cwd).trim();
  const branch = tryRun('git', ['branch', '--show-current'], root)?.trim() ?? '';
  const plans = readPlans(root);
  const repoInfo = readRepo(root, warnings);
  const repo = { root, branch, defaultBranch: repoInfo?.defaultBranchRef.name ?? null, nameWithOwner: repoInfo?.nameWithOwner ?? null, url: repoInfo?.url ?? null };
  const onlyPlan = plans.length === 1 ? plans[0] : undefined;
  const issueNumber = issueArg ?? issueFromBranch(branch) ?? (planFor(plans, null, branch) ?? onlyPlan)?.issue?.number ?? undefined;
  const plan = planFor(plans, issueNumber, branch);
  const base = {
    generatedAt: new Date().toISOString(), warnings, repo,
    branchState: readBranch(root, repo.defaultBranch), worktrees: readWorktrees(root),
    plans, currentPlan: plan?.file ?? null, issue: null, tree: null, ancestors: [], prs: [],
  };
  if (!repoInfo || !issueNumber) {
    if (!issueNumber) warnings.push(`no issue found for branch ${branch || '(detached)'}`);
    return base;
  }

  const prs = readPullRequests(root, warnings);
  try {
    const here = { repo: repo.nameWithOwner, number: issueNumber };
    const ancestors = readAncestors(here);
    const top = ancestors[0] ? { repo: ancestors[0].repository.nameWithOwner, number: ancestors[0].number } : here;
    const tree = readTree(top);
    if (!tree) throw new Error(`issue ${top.repo}#${top.number} not found`);
    const issue = findInTree(tree, here) ?? readTree(here);
    if (!issue) throw new Error(`issue #${issueNumber} not found`);
    issue.comments = readComments(here);
    for (const ancestor of ancestors) ancestor.comments = readComments({ repo: ancestor.repository.nameWithOwner, number: ancestor.number });
    decorate(tree, prs, base.worktrees, repo.nameWithOwner);
    issue.slices = sliceStates(issue, plan, root);
    return {
      ...base, prs: prs.filter(pr => relatedTo(pr, issueNumber)),
      issue: strip(issue), tree: strip(tree), ancestors: ancestors.map(strip),
    };
  } catch (error) {
    warnings.push(`could not read the issue from GitHub: ${firstLine(error)}`);
    return { ...base, prs: prs.filter(pr => relatedTo(pr, issueNumber)) };
  }
}

function readRepo(root, warnings) {
  try {
    return JSON.parse(run('gh', ['repo', 'view', '--json', 'nameWithOwner,defaultBranchRef,url'], root));
  } catch (error) {
    warnings.push(`no GitHub data: ${firstLine(error)}`);
    return null;
  }
}

function firstLine(error) {
  return String(error.stderr || error.message).trim().split(/\r?\n/)[0];
}

function issueFromBranch(branch) {
  const match = /^(\d+)-/.exec(branch);
  return match ? Number(match[1]) : undefined;
}

function planFor(plans, issueNumber, branch) {
  return plans.find(p => branch && p.branch === branch)
    ?? (issueNumber ? plans.find(p => p.issue?.number === issueNumber) : undefined)
    ?? (plans.length === 1 && !plans[0].issue && !plans[0].branch ? plans[0] : undefined);
}

function readBranch(root, defaultBranch) {
  const base = defaultBranch ? `origin/${defaultBranch}` : null;
  const compared = base && tryRun('git', ['rev-parse', '--verify', '--quiet', base], root) != null;
  const log = compared ? tryRun('git', ['log', '--format=%h%x09%s%x09%cI', `${base}..HEAD`, '-n', '30'], root) : null;
  const status = tryRun('git', ['status', '--porcelain'], root);
  return {
    head: tryRun('git', ['rev-parse', '--short', 'HEAD'], root)?.trim() ?? null,
    base: compared ? base : null,
    ahead: compared ? Number(tryRun('git', ['rev-list', '--count', `${base}..HEAD`], root)) : null,
    commits: log ? log.split('\n').map(line => { const [sha, subject, date] = line.split('\t'); return { sha, subject, date }; }) : [],
    uncommitted: status ? status.split('\n').filter(Boolean).map(line => ({ state: line.slice(0, 2).trim(), path: line.slice(3) })) : [],
    pushed: tryRun('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], root)?.trim() || null,
  };
}

function readWorktrees(root) {
  const porcelain = tryRun('git', ['worktree', 'list', '--porcelain'], root) ?? '';
  return porcelain.split(/\r?\n\r?\n/).filter(Boolean).map(block => {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? null;
    return { path, branch, issue: branch ? issueFromBranch(branch) ?? null : null, current: resolve(path) === resolve(root) };
  });
}

function readPullRequests(root, warnings) {
  const json = tryRun('gh', ['pr', 'list', '--state', 'all', '--limit', '200', '--json', 'number,title,state,isDraft,headRefName,url,body,mergedAt,createdAt'], root);
  if (json == null) warnings.push('could not list pull requests');
  return json ? JSON.parse(json).map(pr => ({ ...pr, issues: issuesNamedBy(pr) })) : [];
}

function issuesNamedBy(pr) {
  const named = new Set();
  const fromBranch = issueFromBranch(pr.headRefName);
  if (fromBranch) named.add(fromBranch);
  for (const match of (pr.title + '\n' + (pr.body ?? '')).matchAll(/(?<![\w/])#(\d+)\b/g)) named.add(Number(match[1]));
  return [...named];
}

function relatedTo(pr, number) {
  return pr.issues.includes(number);
}

function graphql(query, ref) {
  const [owner, name] = ref.repo.split('/');
  const response = JSON.parse(run('gh', ['api', 'graphql', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${ref.number}`]));
  if (response.errors?.length) throw new Error(response.errors[0].message);
  return response.data;
}

function readAncestors(start) {
  const chain = [];
  let current = start;
  for (let depth = 0; depth < 6; depth++) {
    const data = graphql(`query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){parent{${ISSUE_FIELDS}}}}}`, current);
    const parent = data.repository?.issue?.parent;
    if (!parent) break;
    chain.unshift(withDesign(parent));
    current = { repo: parent.repository.nameWithOwner, number: parent.number };
  }
  return chain;
}

function readTree(ref) {
  const nested = (depth) => depth === 0 ? ISSUE_FIELDS : `${ISSUE_FIELDS} subIssues(first:50){nodes{${nested(depth - 1)}}}`;
  const data = graphql(`query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){${nested(3)}}}}`, ref);
  const issue = data.repository?.issue;
  return issue ? shape(issue) : null;
}

function shape(node) {
  const { subIssues, ...rest } = node;
  return { ...withDesign(rest), children: (subIssues?.nodes ?? []).map(shape) };
}

function withDesign(issue) {
  return { ...issue, design: parseDesign(issue.body ?? '') };
}

function findInTree(node, ref) {
  if (node.number === ref.number && node.repository.nameWithOwner === ref.repo) return node;
  for (const child of node.children ?? []) {
    const found = findInTree(child, ref);
    if (found) return found;
  }
  return undefined;
}

function readComments(ref) {
  const json = tryRun('gh', ['api', `repos/${ref.repo}/issues/${ref.number}/comments`, '--paginate', '--slurp']);
  if (!json) return [];
  return JSON.parse(json).flat().map(c => ({
    url: c.html_url, author: c.user.login, date: c.created_at,
    headline: headline(c.body), body: c.body,
  }));
}

function headline(markdown) {
  const first = markdown.split(/\r?\n/).find(line => line.trim()) ?? '';
  return first.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
}

function strip(node) {
  if (!node) return node;
  const { body, ...rest } = node;
  return { ...rest, children: node.children?.map(strip) };
}

function decorate(node, prs, worktrees, repo) {
  const local = node.repository.nameWithOwner === repo;
  node.prs = local ? prs.filter(pr => issueFromBranch(pr.headRefName) === node.number || (pr.body ?? '').match(new RegExp(`(?:Closes|Fixes|Part of)\\s+#${node.number}\\b`, 'i')))
    .map(({ number, title, state, isDraft, url, headRefName }) => ({ number, title, state, isDraft, url, headRefName })) : [];
  node.worktrees = local ? worktrees.filter(w => w.issue === node.number).map(w => ({ path: w.path, branch: w.branch, current: w.current })) : [];
  for (const child of node.children ?? []) decorate(child, prs, worktrees, repo);
}

// ---- design section ----

function parseDesign(body) {
  const start = body.indexOf('<!-- flow:design -->');
  if (start < 0) return null;
  const end = body.indexOf('<!-- /flow:design -->', start);
  const text = body.slice(start, end < 0 ? undefined : end).replace(/\r\n/g, '\n');
  return {
    readiness: lineField(text, 'Readiness'),
    assessed: lineField(text, 'Assessed'),
    goal: lineField(text, 'Goal'),
    problem: paragraph(text, 'Problem'),
    outcome: paragraph(text, 'Outcome'),
    scope: paragraph(text, 'Scope'),
    slices: listUnder(text, 'Slices'),
    flags: lineField(text, 'Flags'),
  };
}

function lineField(text, key, prefix = '') {
  return new RegExp(`^${prefix}${key}:[ \\t]*(\\S.*)$`, 'mi').exec(text)?.[1].trim() ?? null;
}

function paragraph(text, label) {
  const match = new RegExp(`\\*\\*${label}\\.\\*\\*([\\s\\S]*?)(?=\\n\\n\\*\\*|\\n###|$)`).exec(text);
  return match ? match[1].trim() : null;
}

function listUnder(text, heading) {
  const match = new RegExp(`### ${heading}\\n([\\s\\S]*?)(?=\\n###|$)`).exec(text);
  if (!match) return [];
  return match[1].split('\n').map(line => /^\s*(\d+)\.\s+(.+)$/.exec(line)).filter(Boolean).map(([, n, rest]) => ({
    number: Number(n),
    text: rest.trim(),
    title: rest.split(/[:.]\s*specs?\b/i)[0].trim(),
    specs: [...new Set([...rest.matchAll(/`([a-z0-9_-]+\/[a-z0-9_-]+)(?:#[\w-]+)?`/g)].map(m => m[1]))],
  }));
}

function sliceStates(issue, plan, root) {
  const slices = issue.design?.slices ?? [];
  const current = plan?.issue?.number === issue.number ? plan.issue.slice ?? (slices.length === 1 ? 1 : null) : null;
  return slices.map(slice => {
    const specs = slice.specs.map(id => ({ id, status: specStatus(root, id) }));
    let state;
    if (issue.state === 'CLOSED') state = 'done';
    else if (current != null) state = slice.number < current ? 'done' : slice.number === current ? 'active' : 'todo';
    else if (!specs.length) state = 'unknown';
    else state = specs.every(s => s.status === 'implemented') ? 'done' : 'todo';
    return { ...slice, specs, state };
  });
}

function specStatus(root, id) {
  const file = join(root, 'specs', `${id}.md`);
  if (!existsSync(file)) return 'missing';
  return /^status:\s*(\S+)/m.exec(readFileSync(file, 'utf8'))?.[1] ?? 'unknown';
}

// ---- plans ----

function readPlans(root) {
  const dir = join(root, 'plans');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.md')).map(file => parsePlan(file, readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n')));
}

function parsePlan(file, markdown) {
  const header = markdown.split(/\n## /)[0];
  const field = (key) => lineField(header, key);
  const issueLine = field('Issue');
  const sections = markdown.split(/\n(?=## )/).slice(1).map(section => {
    const [titleLine, ...lines] = section.split('\n');
    return { title: titleLine.replace(/^##\s*/, '').trim(), body: lines.join('\n').trim() };
  });
  const state = sections.find(s => s.title === 'State')?.body ?? '';
  const stateField = (key) => lineField(state, key, '-[ \\t]*');
  const currentPhase = stateField('Current phase');

  const phases = sections.filter(s => /^(Phase \d+|Setup)\b/i.test(s.title)).map(s => {
    const boxes = [...s.body.matchAll(/^\s*-\s*\[( |x|X)\]\s*(.*)$/gm)];
    const number = /^Phase (\d+)/i.exec(s.title)?.[1];
    return {
      title: s.title, number: number == null ? null : Number(number), anchor: slug(s.title),
      total: boxes.length, done: boxes.filter(b => b[1] !== ' ').length,
      tasks: boxes.map(b => ({ done: b[1] !== ' ', text: b[2].trim() })),
      skipped: /^Skipped\b/m.test(s.body), gate: lineField(s.body, 'Gate'),
    };
  });
  const currentIndex = phases.findIndex(p => isCurrentPhase(p, currentPhase));
  phases.forEach((phase, index) => {
    const complete = phase.total > 0 && phase.done === phase.total;
    if (phase.skipped) phase.state = 'skipped';
    else if (index === currentIndex) phase.state = complete || /at (its|the) gate/i.test(currentPhase) ? 'at-gate' : 'active';
    else if (complete || (currentIndex >= 0 && index < currentIndex)) phase.state = 'done';
    else phase.state = 'todo';
  });

  return {
    file: `plans/${file}`,
    title: /^#\s+(.+)$/m.exec(header)?.[1] ?? file,
    specs: field('Specs'),
    branch: field('Branch'),
    created: field('Created'),
    issue: issueLine ? { text: issueLine, number: Number(/#(\d+)/.exec(issueLine)?.[1]) || null, slice: Number(/slice (\d+)/i.exec(issueLine)?.[1]) || null } : null,
    state: { currentPhase, gatesPassed: stateField('Gates passed'), updated: stateField('Updated'), needsYou: stateField('Needs you') },
    phases,
    decisions: bullets(sections.find(s => s.title === 'Decisions')?.body),
    deviations: bullets(sections.find(s => s.title === 'Deviations')?.body),
    markdown,
  };
}

function isCurrentPhase(phase, currentPhase) {
  if (!currentPhase) return false;
  if (/^setup\b/i.test(currentPhase)) return /^setup\b/i.test(phase.title);
  const number = /^(?:phase[ \t]*)?(\d+)/i.exec(currentPhase)?.[1];
  return number != null && phase.number === Number(number);
}

function bullets(body) {
  if (!body) return [];
  return body.split(/\n(?=- )/).map(b => b.replace(/^- /, '').trim()).filter(b => b && !/^Record here/i.test(b));
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// ---- terminal summary ----

function orientation(d) {
  if (!d.issue) return { goal: null, where: [], needs: [], branch: d.repo.branch };
  const top = d.ancestors[0] ?? d.issue;
  const plan = d.plans.find(p => p.file === d.currentPlan) ?? null;
  const where = [{ label: `#${d.issue.number} ${d.issue.title}`, anchor: 'issue' }];
  const slices = d.issue.slices ?? [];
  const active = slices.find(s => s.state === 'active');
  if (active) where.push({ label: `Slice ${active.number} of ${slices.length}: ${active.title}`, anchor: 'slices' });
  const phase = plan?.phases.find(p => p.state === 'active' || p.state === 'at-gate') ?? null;
  if (phase) {
    const last = plan.phases.filter(p => p.number != null).at(-1)?.number;
    const label = phase.number == null ? `${phase.title} (before phase 1)` : `Phase ${phase.number} of ${last}: ${phase.title.replace(/^Phase \d+:\s*/i, '')}`;
    where.push({ label, anchor: `plan-${phase.anchor}` });
  }
  return {
    goal: { text: top.design?.goal ?? top.title, number: top.number, url: top.url, outcome: top.design?.outcome ?? null },
    where, needs: needsYou(d, plan, phase), plan: plan?.file ?? null, updated: plan?.state.updated ?? null,
  };
}

function needsYou(d, plan, phase) {
  const needs = [];
  const stated = plan?.state.needsYou;
  if (stated && !/^(none|nothing|n\/a|-)\.?$/i.test(stated)) needs.push(stated);
  for (const task of phase?.tasks ?? []) {
    const owner = /^(owner|you|manual check)\b[:,]?\s*(.*)$/i.exec(task.text);
    if (owner && !task.done) needs.push(owner[2].charAt(0).toUpperCase() + owner[2].slice(1));
  }
  if (phase?.state === 'at-gate' && !needs.length) needs.push(`Approve the ${phase.title.split(':')[0]} gate so it can be committed`);
  if (plan || needs.length || d.issue.state === 'CLOSED') return needs;

  const open = d.prs.filter(pr => pr.state === 'OPEN');
  const readiness = d.issue.design?.readiness;
  const unspecced = (d.issue.slices ?? []).find(s => s.state !== 'done')?.specs.filter(s => s.status === 'missing' || s.status === 'draft') ?? [];
  const unproposed = d.branchState.ahead > 0 && !d.prs.some(pr => pr.headRefName === d.repo.branch);
  if (open.length) needs.push(`Review and merge ${open.map(pr => `PR #${pr.number}`).join(', ')}`);
  else if (unproposed) needs.push(`The work on ${d.repo.branch} has no pull request yet: ask for one when you are ready`);
  else if (!readiness || !/^ready/i.test(readiness)) needs.push(`The design is not ready yet: run /flow:design ${d.issue.number}`);
  else if (unspecced.length) needs.push(`Write the specs: ${unspecced.map(s => `/flow:spec ${s.id}`).join(', ')}`);
  else needs.push(`There is no plan on this branch yet: run /flow:pickup ${d.issue.number} for the next step`);
  return needs;
}

function summary(o, page) {
  const link = `Page:  ${page}#${o.where.at(-1)?.anchor ?? 'overview'}`;
  if (!o.goal) return [`No issue found for branch ${o.branch || '(detached)'}`, link].join('\n');
  return [
    `Goal:  ${o.goal.text} (#${o.goal.number})`,
    `Where: ${o.where.map(w => w.label).join(' > ')}`,
    `Needs: ${o.needs.length ? o.needs.join('; ') : 'nothing from you'}`,
    link,
  ].join('\n');
}
