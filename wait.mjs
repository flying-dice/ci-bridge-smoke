import { setTimeout as sleep } from 'node:timers/promises';
const [sha,branch] = process.argv.slice(2);
const repo = 'flying-dice/ci-bridge-smoke';
const api = 'https://api.github.com/repos/'+repo;
const token = process.env.GH_ACTIONS_READ_TOKEN;
const headers = token ? {Authorization:'Bearer '+token} : {};
const clean = s => String(s).replace(/[\x00-\x09\x0b-\x1f\x7f]/g,'').replace(/section_(start|end):/g,'section-$1:');
const log = s => console.log('[GitHub] '+clean(s).split('\n').join('\n         '));
const seen = new Map();
function change(key,status,line) {
  if(seen.get(key)!==status){seen.set(key,status);log(line)}
}
async function get(path) {
  const response = await fetch(api+path,{headers,redirect:'error',signal:AbortSignal.timeout(12000)});
  if(!response.ok) throw Error('GitHub API HTTP '+response.status+' (remaining requests: '+response.headers.get('x-ratelimit-remaining')+')');
  return response.json();
}
async function failure(job) {
  log('Failed job: '+job.html_url);
  if(token){
    try {
      const res=await fetch(api+'/actions/jobs/'+job.id+'/logs',{headers,redirect:'manual',signal:AbortSignal.timeout(12000)});
      if(res.status!==302) throw Error();
      const url=new URL(res.headers.get('location'));
      if(url.protocol!=='https:') throw Error();
      const body=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!body.ok) throw Error();
      let tail='';
      for await(const chunk of body.body)tail=(tail+Buffer.from(chunk).toString()).slice(-6000);
      if(tail.trim()){log(tail.trim().split('\n').slice(-40).join('\n'));return}
    } catch {log('Log download unavailable. Checking annotations.')}
  }
  const id=job.check_run_url?.match(/check-runs\/(\d+)$/)?.[1];
  if(!id)return;
  const notes=await get('/check-runs/'+id+'/annotations');
  for(const note of notes.filter(n=>n.annotation_level==='failure').slice(0,4))log(note.message.slice(-1800));
}
async function watch(){
  if(!/^[a-f0-9]{40}$/.test(sha)||!/^smoke\/[a-zA-Z0-9-]+$/.test(branch))throw Error('Invalid SHA or branch');
  const filters=new URLSearchParams({head_sha:sha,branch,event:'push'});
  log('Waiting for '+branch+' at '+sha);
  const end=Date.now()+6*60*1000;
  let run;
  while(Date.now()<end){
    if(!run) {
      const list=await get('/actions/workflows/smoke.yml/runs?'+filters);
      run=list.workflow_runs.filter(r=>r.head_sha===sha && r.head_branch===branch &&
        r.head_repository?.full_name===repo && r.event==='push' &&
        r.path==='.github/workflows/smoke.yml').sort((a,b)=>b.id-a.id)[0];
      if(run)log(run.html_url);
    } else run=await get('/actions/runs/'+run.id);
    if(run){
      if(run.head_sha!==sha||run.head_branch!==branch)throw Error('Run mismatch');
      change('run',run.status,'Workflow '+run.status);
      const {jobs}=await get('/actions/runs/'+run.id+'/attempts/'+run.run_attempt+'/jobs?per_page=100');
      for(const job of jobs){
        for(const step of job.steps??[]){
          const status=step.conclusion||step.status;
          const icon=({success:'✓',failure:'✗',in_progress:'⟳',queued:'○',pending:'○',skipped:'–'})[status]||status;
          const time=step.completed_at && step.started_at ? '  '+Math.round((Date.parse(step.completed_at)-Date.parse(step.started_at))/1000)+'s':'';
          change(job.id+':'+step.number,status,icon+' '+job.name+' / '+step.name+time);
        }
      }
      if(run.status==='completed'){
        for(const j of jobs.filter(j=>j.conclusion==='failure'))await failure(j).catch(()=>log('See the linked job for details.'));
        log('Workflow '+run.conclusion);
        return run.conclusion==='success' && jobs.some(j=>j.name==='rust'&&j.conclusion==='success') ? 0 : 1;
      }
    }
    await sleep(token?5000:15000);
  }
  throw Error('Timed out waiting for a matching completed workflow');
}
watch().then(code=>process.exitCode=code).catch(e=>{log(e.message);process.exitCode=2});
