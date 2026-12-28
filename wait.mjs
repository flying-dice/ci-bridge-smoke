const [sha, branch] = process.argv.slice(2);
const project = "flying-dice/ci-bridge-smoke";
if (!/^[0-9a-f]{40}$/.test(sha) || !/^smoke\/[a-zA-Z0-9-]+$/.test(branch)) throw Error('Invalid SHA or branch');
const filters = new URLSearchParams({head_sha:sha, branch, event:"push"});
const url = "https://api.github.com/repos/"+project+"/actions/workflows/smoke.yml/runs?"+filters;
for (let i = 0; i < 20; i++) {
  const result = await fetch(url, {signal: AbortSignal.timeout(12000)});
  if (!result.ok) throw Error("GitHub HTTP "+result.status);
  const {workflow_runs} = await result.json();
  const run = workflow_runs.filter(r => r.head_sha===sha && r.head_branch===branch &&
    r.event==="push" && r.head_repository?.full_name===project &&
    r.path===".github/workflows/smoke.yml").sort((a,b)=>b.id-a.id)[0];
  console.log(sha, run?.html_url ?? 'waiting for run', run?.status, run?.conclusion);
  if (run?.status==="completed") process.exit(run.conclusion==="success" ? 0 : 1);
  await new Promise(resolve=>setTimeout(resolve,15000));
}
throw Error('No completed matching run within polling limit');
