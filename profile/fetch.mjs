// Reads public profile data from the GitHub GraphQL API and saves it to
// profile/data/github.json. Needs GITHUB_TOKEN; without it, exits quietly.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. The cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'profile-cards',
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API error (${res.status}): ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data;
}

const login = config.username;

const main = await gql(
  `query($login: String!) {
    user(login: $login) {
      name
      createdAt
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      contributionsCollection {
        contributionYears
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount contributionLevel } }
        }
      }
      repositories(ownerAffiliations: OWNER, privacy: PUBLIC, first: 100, isFork: false) {
        totalCount
        nodes {
          name
          description
          url
          stargazerCount
          primaryLanguage { name color }
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges { size node { name color } }
          }
          repositoryTopics(first: 5) { nodes { topic { name } } }
        }
      }
    }
  }`,
  { login },
);

const user = main.user;
if (!user) throw new Error(`No GitHub user called ${login}`);

// Commits across every year the account has been active.
let commits = 0;
for (const year of user.contributionsCollection.contributionYears) {
  const from = `${year}-01-01T00:00:00Z`;
  const to = `${year}-12-31T23:59:59Z`;
  const d = await gql(
    `query($login: String!, $from: DateTime!, $to: DateTime!) {
      user(login: $login) {
        contributionsCollection(from: $from, to: $to) { totalCommitContributions }
      }
    }`,
    { login, from, to },
  );
  commits += d.user.contributionsCollection.totalCommitContributions;
}

const repos = user.repositories.nodes;
const languages = {};
for (const repo of repos) {
  for (const edge of repo.languages.edges) {
    languages[edge.node.name] = (languages[edge.node.name] ?? 0) + edge.size;
  }
}

const days = user.contributionsCollection.contributionCalendar.weeks.flatMap((w) =>
  w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount })),
);

const data = {
  fetchedAt: new Date().toISOString(),
  login,
  name: user.name,
  stats: {
    commits,
    prs: user.pullRequests.totalCount,
    issues: user.issues.totalCount,
    stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
    repos: user.repositories.totalCount,
    followers: user.followers.totalCount,
  },
  languages,
  calendar: {
    total: user.contributionsCollection.contributionCalendar.totalContributions,
    days,
  },
  repos: repos.map((r) => ({
    name: r.name,
    description: r.description,
    url: r.url,
    stars: r.stargazerCount,
    language: r.primaryLanguage?.name ?? null,
    topics: r.repositoryTopics.nodes.map((n) => n.topic.name),
  })),
};

await mkdir(path.join(here, 'data'), { recursive: true });
await writeFile(path.join(here, 'data', 'github.json'), JSON.stringify(data, null, 2));
console.log(
  `fetch: saved ${days.length} days, ${repos.length} repos, ${commits} commits to profile/data/github.json`,
);
