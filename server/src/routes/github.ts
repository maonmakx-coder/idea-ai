import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { parse } from '../validate.js';
import { filesSchema } from '../services/sitefiles.js';

/**
 * Exports project files to a GitHub repository using a token the user supplies for this request.
 * The token is used once and never stored.
 */
export const githubRouter = Router();

async function gh(token: string, method: string, url: string, body?: unknown) {
  const res = await fetch(`https://api.github.com${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'idea-ai-exporter',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.status === 204 ? {} : await res.json().catch(() => ({}));
  return { status: res.status, json: json as Record<string, any> };
}

githubRouter.post('/export', async (req, res) => {
  const b = parse(
    z.object({
      token: z.string().min(20).max(300),
      repo: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/),
      private: z.boolean().default(true),
      description: z.string().max(300).default('Created with IDEA AI'),
      message: z.string().max(200).default('Update from IDEA AI'),
      files: filesSchema.min(1),
    }),
    req.body,
  );
  const me = await gh(b.token, 'GET', '/user');
  if (me.status !== 200) throw new HttpError(401, 'GITHUB_AUTH', 'GitHub rejected the token. Use a token with "repo" scope (or Contents: write).');
  const owner = me.json.login as string;

  let repo = await gh(b.token, 'GET', `/repos/${owner}/${b.repo}`);
  if (repo.status === 404) {
    repo = await gh(b.token, 'POST', '/user/repos', { name: b.repo, private: b.private, description: b.description, auto_init: true });
    if (repo.status >= 300) throw new HttpError(502, 'GITHUB_ERROR', `Could not create repository: ${repo.json.message ?? repo.status}`);
  }
  const branch = repo.json.default_branch ?? 'main';

  // Build a single commit with all files via the Git Data API.
  const ref = await gh(b.token, 'GET', `/repos/${owner}/${b.repo}/git/ref/heads/${branch}`);
  if (ref.status !== 200) throw new HttpError(502, 'GITHUB_ERROR', 'Could not read the repository branch');
  const parentSha = ref.json.object.sha as string;
  const parent = await gh(b.token, 'GET', `/repos/${owner}/${b.repo}/git/commits/${parentSha}`);
  const tree = await gh(b.token, 'POST', `/repos/${owner}/${b.repo}/git/trees`, {
    base_tree: parent.json.tree.sha,
    tree: b.files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
  });
  if (tree.status >= 300) throw new HttpError(502, 'GITHUB_ERROR', `Could not create tree: ${tree.json.message}`);
  const commit = await gh(b.token, 'POST', `/repos/${owner}/${b.repo}/git/commits`, {
    message: b.message,
    tree: tree.json.sha,
    parents: [parentSha],
  });
  if (commit.status >= 300) throw new HttpError(502, 'GITHUB_ERROR', `Could not create commit: ${commit.json.message}`);
  const upd = await gh(b.token, 'PATCH', `/repos/${owner}/${b.repo}/git/refs/heads/${branch}`, { sha: commit.json.sha });
  if (upd.status >= 300) throw new HttpError(502, 'GITHUB_ERROR', `Could not update branch: ${upd.json.message}`);
  res.json({ url: `https://github.com/${owner}/${b.repo}`, commit: commit.json.sha, branch });
});
