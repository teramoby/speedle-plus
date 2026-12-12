/* Execute the workflow's actual GitHub scripts with isolated GitHub API mocks. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const workflow = fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/reviewbot.yml'), 'utf8');

function scriptFor(stepName) {
  const start = workflow.indexOf(`      - name: ${stepName}\n`);
  assert.notEqual(start, -1, `workflow step exists: ${stepName}`);
  const scriptStart = workflow.indexOf('          script: |\n', start);
  assert.notEqual(scriptStart, -1, `GitHub script exists: ${stepName}`);
  const lines = workflow.slice(scriptStart + '          script: |\n'.length).split('\n');
  const script = [];
  for (const line of lines) {
    if (line && !line.startsWith('            ')) break;
    script.push(line.slice(12));
  }
  return script.join('\n');
}
const mergeScript = scriptFor('Wait for required CI checks and merge');
const duplicateScript = scriptFor('Check for an existing review of this commit');
const publishScript = scriptFor('Create ReviewBot review for commit');
function shellFor(stepName) {
  const start=workflow.indexOf(`      - name: ${stepName}\n`);
  assert.notEqual(start,-1,`workflow step exists: ${stepName}`);
  const runStart=workflow.indexOf('        run: |\n',start);
  assert.notEqual(runStart,-1,`shell exists: ${stepName}`);
  const script=[];
  for(const line of workflow.slice(runStart+'        run: |\n'.length).split('\n')) {
    if(line && !line.startsWith('          '))break;
    script.push(line.slice(10));
  }
  return script.join('\n');
}
const capturedHeadScript=shellFor('Verify captured pull request head');
const HEAD = '1'.repeat(40), BASE = '2'.repeat(40), OTHER = '3'.repeat(40);
const owner = 'teramoby', repo = 'speedle-plus', number = 70;
const names = ['lint / execute', 'test (file) / execute', 'test (etcd) / execute', 'build / execute'];
const clone = (value) => JSON.parse(JSON.stringify(value));
const resolveScript = scriptFor('Resolve pull request from GitHub');
const router = fs.readFileSync(path.join(__dirname, '../../.github/workflows/reviewbot-pr.yml'), 'utf8');
const repoInfo = {id: 42, full_name: owner + '/' + repo};
const source = {sha: HEAD, ref: 'topic', repo: repoInfo};
const trigger = {
  name: 'ReviewBot PR', event: 'pull_request', conclusion: 'success', display_title: 'An untrusted PR title',
  path: '.github/workflows/reviewbot-pr.yml', repository: repoInfo, head_repository: repoInfo,
  head_sha: HEAD, head_branch: source.ref, pull_requests: [{number, head: {sha: HEAD}}],
};
async function resolveReview(changedRun = {}, changedPull = {}, candidates = [{number,head:source}]) {
  const context = {repo: {owner, repo}, payload: {workflow_run: {...trigger, ...changedRun}}};
  const data = {
    number, state: 'open', draft: false, user: {type:'User', login:'user'},
    head: source, base: {sha: BASE, repo: repoInfo}, ...changedPull,
  };
  const values = {};
  const github = {rest:{pulls:{list: async args => {
    assert.deepEqual(args, {owner,repo,state:'open',head:'fork:topic',per_page:2});
    return {data:candidates};
  }, get: async args => {
    assert.deepEqual(args, {owner, repo, pull_number: number});
    return {data};
  }}}};
  await new AsyncFunction('github','context','core',resolveScript)(github,context,{
    setOutput: (key,value) => { values[key] = value; }, notice: () => {},
  });
  return values;
}
test('PR router leaves identity resolution to the default branch workflow', () => {
  assert.match(router, /pull_request:\s+types: \[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(router, /permissions: \{\}/);
  assert.match(router, /runs-on: ubuntu-24.04/);
  assert.doesNotMatch(router, /uses:|secrets\.|self-hosted|pull_request_target|run-name:/);
  assert.match(workflow, /workflow_run:\s+workflows: \[ReviewBot PR\]\s+types: \[completed\]/);
  assert.doesNotMatch(workflow, /pull_request_target|github\.event\.pull_request|context\.issue\.number/);
});
test('live GitHub identities determine routing and eligibility for dependency checks', async () => {
  assert.deepEqual(await resolveReview(), {pull_number:'70',head_sha:HEAD,base_sha:BASE,
    local_author:'true',dependabot:'false'});
  const bot = {type:'Bot',login:'dependabot[bot]'};
  assert.equal((await resolveReview({}, {user:bot})).dependabot, 'true');
  assert.equal((await resolveReview({}, {user:{type:'Bot', login:'other[bot]'}})).dependabot,'false');
  assert.equal((await resolveReview({}, {user:null})).local_author,'false');
  const fork = {id: 88, full_name: 'fork/speedle-plus', owner:{login:'fork'}};
  for (const candidates of [[], trigger.pull_requests.concat(trigger.pull_requests)]) {
    assert.deepEqual(await resolveReview({head_repository:fork,pull_requests:[]}, {}, candidates), {});
  }
  const out = await resolveReview({head_repository:fork,pull_requests:[]}, {head:{...source,repo:fork},user:bot});
  assert.equal(out.local_author,'false');
  assert.equal(out.dependabot,'false');
  assert.equal(out.pull_number,'70');
});
test('unrelated runs, stale revisions and closed or draft PRs cannot request model calls', async () => {
  for (const change of [
    {event:'push'}, {conclusion:'failure'}, {name:'other'}, {path:'other'}, {head_repository:null},
    {repository:{full_name:'wrong/repo'}}, {head_repository:{id:99}}, {head_branch:'wrong'},
    {head_sha:OTHER}, {head_sha:'short'}, {pull_requests:[{number:-1,head:source}]},
    {pull_requests:[{number:9007199254740992,head:source}]}, {pull_requests:[{number,head:{sha:OTHER}}]},
  ]) assert.deepEqual(await resolveReview(change), {}, JSON.stringify(change));
  for (const change of [
    {number:71}, {state:'closed'}, {draft:true}, {head:{...source,repo:null}},
    {head:{...source,sha:OTHER}}, {base:{sha:BASE,repo:{full_name:'other/repo'}}},
  ]) assert.deepEqual(await resolveReview({},change), {}, JSON.stringify(change));
});

function runCapturedHeadFixture(matches) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'reviewbot-head-'));
  const git=(...args)=>{
    const result=spawnSync('git',args,{cwd:directory,encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);return result.stdout.trim();
  };
  try {
    git('init','-qb','fixture');
    git('-c','user.name=ReviewBot fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','Captured head fixture');
    const actual=git('rev-parse','HEAD');
    git('remote','add','origin',directory);
    git('update-ref','refs/pull/70/head',actual);
    git('-c','user.name=ReviewBot fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-qm','Trusted revision');
    const trusted=git('rev-parse','HEAD');
    const result=spawnSync('bash',['-c',capturedHeadScript],{cwd:directory,encoding:'utf8',env:{...process.env,PULL_NUMBER:'70',HEAD_SHA:matches?actual:'0'.repeat(40)}});
    assert.equal(git('rev-parse','HEAD'),trusted);
    return result;
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
}
test('fetch uses persistent PR head ref with a captured immutable SHA guard',()=>{
  assert.match(workflow,/ref: \$\{\{ github\.workflow_sha \}\}/);
  assert.match(capturedHeadScript,/git fetch .*refs\/pull\/\$PULL_NUMBER\/head/);
  const verify=workflow.slice(workflow.indexOf('      - name: Verify captured pull request head'));
  assert.match(verify,/HEAD_SHA: \$\{\{ needs\.prepare\.outputs\.head_sha \}\}/);
  assert.ok(workflow.indexOf('      - name: Verify captured pull request head')<workflow.indexOf('      - name: Run ReviewBot'));
});
test('captured-head shell accepts the exact event head SHA',()=>assert.equal(runCapturedHeadFixture(true).status,0));
test('captured-head shell rejects a PR ref that advanced before checkout',()=>{
  const result=runCapturedHeadFixture(false);assert.notEqual(result.status,0);assert.match(result.stderr,/head advanced before fetch/);
});
function pull(overrides = {}) {
  return {state:'open', draft:false, user:{login:'dependabot[bot]'}, head:{sha:HEAD,repo:{full_name:`${owner}/${repo}`}},base:{sha:BASE},merge_commit_sha:OTHER,...overrides};
}
function run(overrides = {}) {
  return {id:101,head_sha:HEAD,event:'pull_request',path:'.github/workflows/ci.yml',head_repository:{full_name:`${owner}/${repo}`},pull_requests:[{number,head:{sha:HEAD},base:{sha:BASE}}],status:'completed',conclusion:'success',...overrides};
}
function jobs() { return names.map((name,i)=>({id:i+1,name,head_sha:HEAD,status:'completed',conclusion:'success'})); }
function after(sequence, index) { return clone(sequence[Math.min(index, sequence.length-1)]); }

async function executeMerge(options = {}) {
  const calls = [], failures = [], notices = [], outputs = {};
  let now = 0, pulls = 0, runs = 0, jobReads = 0, merged = false;
  const context = {repo:{owner,repo}};
  const rest = {pulls:{},actions:{}};
  rest.pulls.get = async (args) => {
    calls.push(['pull',args]);
    if(options.getError)throw options.getError;
    return {data:after(options.pulls || [pull()], pulls++)};
  };
  rest.actions.listWorkflowRuns = Symbol('listWorkflowRuns');
  rest.actions.listJobsForWorkflowRun = Symbol('listJobsForWorkflowRun');
  rest.pulls.merge = async (args) => {
    calls.push(['merge',args]);
    if(options.mergeError)throw options.mergeError;
    const data = options.mergeResult || {merged:true};
    merged = data.merged;
    return {data};
  };
  const github = {rest,paginate:async(method,args)=>{
    if(method === rest.actions.listWorkflowRuns){
      calls.push(['runs',args]);
      if(options.runsError)throw options.runsError;
      return after(options.runs || [[run()]], runs++);
    }
    if(method === rest.actions.listJobsForWorkflowRun){
      calls.push(['jobs',args]);
      if(options.jobsError)throw options.jobsError;
      return after(options.jobs || [jobs()], jobReads++);
    }
    throw new Error('unexpected pagination endpoint');
  }};
  const core = {setFailed:message=>failures.push(message),notice:message=>notices.push(message),setOutput:(name,value)=>outputs[name]=value};
  const DateMock = {now:()=>now};
  const setTimeoutMock = (resolve,ms) => {calls.push(['wait',ms]);now += options.waitAdvance || ms;resolve();};
  let thrown;
  try {await new AsyncFunction('github','context','core','Date','setTimeout','process',mergeScript)(github,context,core,DateMock,setTimeoutMock,{env:{HEAD_SHA:HEAD,BASE_SHA:BASE,PULL_NUMBER:String(number)}});}
  catch(error){thrown=error;}
  return {calls,failures,notices,outputs,merged,thrown};
}
function didNotMerge(result) {
  assert.equal(result.calls.some(([type])=>type==='merge'), false, JSON.stringify(result));
  assert.equal(result.merged,false);
}
function failed(result, pattern) {
  didNotMerge(result);
  assert.ok(result.thrown || result.failures.length, JSON.stringify(result));
  if(pattern) assert.match(result.thrown?.message || result.failures.join('\n'),pattern);
}
function passed(result) {
  assert.equal(result.thrown,undefined);
  assert.deepEqual(result.failures,[]);
  assert.equal(result.merged,true);
  assert.deepEqual(result.calls.filter(([type])=>type==='merge').map(([,args])=>args),[{owner,repo,pull_number:number,merge_method:'squash',sha:HEAD}]);
}

test('successful gate queries ci.yml pull_request HEAD, latest jobs, and exact squash SHA', async()=>{
  const result=await executeMerge();passed(result);
  assert.deepEqual(result.calls.find(([type])=>type==='runs')[1],{owner,repo,workflow_id:'ci.yml',event:'pull_request',head_sha:HEAD,per_page:100});
  assert.deepEqual(result.calls.find(([type])=>type==='jobs')[1],{owner,repo,run_id:101,filter:'latest',per_page:100});
  assert.equal(JSON.stringify(result.calls).includes(OTHER),false,'synthetic merge SHA must not be used for checks');
});
test('job-level condition requires safe verdict and same-repository Dependabot',()=>{
  const job=workflow.slice(workflow.indexOf('  automerge-dependabot:'));
  assert.match(job,/needs\.prepare\.outputs\.dependabot == 'true'/);
  assert.match(job,/needs\.review\.outputs\.safe_to_merge == 'true'/);
  assert.match(job,/needs: \[prepare, review, publish\]/);
});
test('dependency auto-merge waiters are grouped per pull request on a hosted runner',()=>{
  const start=workflow.indexOf('  automerge-dependabot:');
  const job=workflow.slice(start,workflow.indexOf('    steps:',start));
  const group=job.match(/^    concurrency:\n      group: (.+)\n      cancel-in-progress: false$/m);
  assert.ok(group,'the waiter must define a non-cancelling concurrency group');
  assert.equal(group[1],'reviewbot-dependabot-automerge-${{ needs.prepare.outputs.pull_number }}',
    'another dependency PR must not share the concurrency group');
  const resolve=number=>group[1].replace(/\$\{\{ needs\.prepare\.outputs\.pull_number \}\}/g,String(number));
  assert.notEqual(resolve(70),resolve(71));
  assert.match(job,/^    runs-on: ubuntu-24\.04$/m,
    'the waiter must not occupy a self-hosted runner while dependency CI runs');
  assert.doesNotMatch(job,/self-hosted|speedle-control/);
});
function mergeJobEligible({reviewResult='success',publishResult='success',safe='true',author='dependabot[bot]',headRepo=`${owner}/${repo}`,cancelledWorkflow=false}={}) {
  const job=workflow.slice(workflow.indexOf('  automerge-dependabot:'));
  const condition=job.match(/    if: >-\n([\s\S]*?)\n    runs-on:/)[1].trim();
  const values={
    'needs.review.result':reviewResult,'needs.publish.result':publishResult,
    'needs.review.outputs.safe_to_merge':safe,
    'needs.prepare.outputs.dependabot':String(author==='dependabot[bot]' && headRepo===owner+'/'+repo),
    'github.repository':`${owner}/${repo}`,
  };
  const expression=condition.replace(/needs\.review\.outputs\.safe_to_merge|needs\.(?:review|publish)\.result|needs\.prepare\.outputs\.dependabot|github\.repository/g,name=>JSON.stringify(values[name]));
  return new Function('always','cancelled',`return (${expression});`)(()=>true,()=>cancelledWorkflow);
}
test('cached safe verdict permits merge job when publication is skipped',()=>assert.equal(mergeJobEligible({publishResult:'skipped'}),true));
test('explicit workflow cancellation blocks cached-safe merge after publication is skipped',()=>assert.equal(mergeJobEligible({publishResult:'skipped',cancelledWorkflow:true}),false));
test('explicit workflow cancellation blocks merge even after successful publication',()=>assert.equal(mergeJobEligible({cancelledWorkflow:true}),false));
for(const reviewResult of ['failure','cancelled','skipped'])test(`cached verdict cannot bypass ${reviewResult} review job`,()=>assert.equal(mergeJobEligible({reviewResult,publishResult:'skipped'}),false));
for(const publishResult of ['failure','cancelled'])test(`${publishResult} publication cannot authorize merge job`,()=>assert.equal(mergeJobEligible({publishResult}),false));
test('skipped publication without cached safe verdict cannot authorize merge job',()=>assert.equal(mergeJobEligible({publishResult:'skipped',safe:'false'}),false));
for(const [name,eventPull] of [['human author',{user:{login:'maintainer'}}],['fork head',{head:{sha:HEAD,repo:{full_name:'other/speedle-plus'}}}]])test(`live identity gate rejects ${name}`,async()=>{
  const result=await executeMerge({pulls:[pull(eventPull)]});failed(result,/Only same-repository Dependabot/);assert.deepEqual(result.calls.map(x=>x[0]),['pull']);
});
for(const [name,changed] of [['closed',{state:'closed'}],['draft',{draft:true}],['changed head',{head:{sha:OTHER}}],['changed base',{base:{sha:OTHER}}]])test(`live pull gate rejects ${name}`,async()=>{
  const result=await executeMerge({pulls:[pull(changed)]});failed(result,/state, head or base changed/);assert.equal(result.calls.some(([type])=>type==='runs'),false);
});
for(const conclusion of ['failure','cancelled','skipped','timed_out','neutral','action_required'])test(`CI run ${conclusion} does not authorize merge`,async()=>failed(await executeMerge({runs:[[run({conclusion})]]}),/CI did not pass/));
for(const conclusion of ['failure','cancelled','skipped','timed_out','neutral','action_required'])test(`required job ${conclusion} does not authorize merge`,async()=>{
  const list=jobs();list[0].conclusion=conclusion;failed(await executeMerge({jobs:[list]}),/Required CI did not pass/);
});
for(const [name,list] of [['missing job',jobs().slice(1)],['wrong head job',jobs().map(j=>({...j,head_sha:OTHER}))],['pending job',jobs().map(j=>({...j,status:'in_progress',conclusion:null}))]])test(`${name} waits then times out without merge`,async()=>{
  const result=await executeMerge({jobs:[list],waitAdvance:900000});failed(result,/Timed out/);assert.equal(result.calls.filter(([type])=>type==='wait').length,1);
});
for(const [name,overrides] of [['wrong workflow',{path:'.github/workflows/other.yml'}],['wrong event',{event:'push'}],['wrong PR',{pull_requests:[{number:71,head:{sha:HEAD},base:{sha:BASE}}]}],['wrong head repository',{head_repository:{full_name:'other/speedle-plus'}}],['missing head repository',{head_repository:null}],['wrong head',{head_sha:OTHER}],['old base CI',{pull_requests:[{number,head:{sha:HEAD},base:{sha:OTHER}}]}],['wrong PR metadata head',{pull_requests:[{number,head:{sha:OTHER},base:{sha:BASE}}]}]])test(`${name} run cannot satisfy trusted CI`,async()=>{
  const result=await executeMerge({runs:[[run(overrides)]],waitAdvance:900000});failed(result,/Timed out/);assert.equal(result.calls.some(([type])=>type==='jobs'),false);
});
test('newest failed run supersedes older successful run even when listed out of order',async()=>failed(await executeMerge({runs:[[run({id:101}),run({id:102,conclusion:'failure'})]]}),/CI did not pass/));
test('latest successful run selected instead of older failure',async()=>{
  const result=await executeMerge({runs:[[run({id:100,conclusion:'failure'}),run({id:102})]]});passed(result);assert.equal(result.calls.find(([type])=>type==='jobs')[1].run_id,102);
});
test('newest pending run supersedes older success and then completes',async()=>{
  const result=await executeMerge({runs:[[run(),run({id:102,status:'in_progress',conclusion:null})],[run(),run({id:102})]]});passed(result);assert.equal(result.calls.filter(([type])=>type==='wait').length,1);assert.equal(result.calls.find(([type])=>type==='jobs')[1].run_id,102);
});
test('missing CI run can arrive after polling',async()=>passed(await executeMerge({runs:[[],[run()]]})));
test('pending required jobs can complete after polling',async()=>passed(await executeMerge({jobs:[jobs().map(j=>({...j,status:'in_progress',conclusion:null})),jobs()]})));
test('changed head during a CI wait prevents a later merge',async()=>failed(await executeMerge({runs:[[],[run()]],pulls:[pull(),pull({head:{sha:OTHER}})]}),/state, head or base changed/));
test('changed base during a CI wait prevents a later merge',async()=>failed(await executeMerge({runs:[[],[run()]],pulls:[pull(),pull({base:{sha:OTHER}})]}),/state, head or base changed/));
for(const name of ['getError','runsError','jobsError','mergeError'])test(`${name} fails closed`,async()=>{
  const result=await executeMerge({[name]:new Error(name)});assert.match(result.thrown?.message || '',new RegExp(name));assert.equal(result.merged,false);
});
test('merge API merged=false is reported as failure',async()=>{
  const result=await executeMerge({mergeResult:{merged:false,message:'base branch modified'}});assert.equal(result.merged,false);assert.match(result.failures.join('\n'),/base branch modified/);
});

function writeReport(env, directory) {
  const report = {
    version: 1,
    message: env.REVIEWBOT_MESSAGE,
    model: Buffer.from(env.MODEL_ID_B64, 'base64').toString('utf8'),
    run_id: env.GITHUB_RUN_ID,
    run_attempt: env.GITHUB_RUN_ATTEMPT,
    pull_number: env.PULL_NUMBER,
    head_sha: env.HEAD_SHA,
    command: env.COMMAND,
  };
  const dir = path.join(directory, 'reviewbot-handoff');
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'report.json'), JSON.stringify(report));
}
async function executeReview(script,reviews,env = {}, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewbot-publish-'));
  const outputs={},created=[],notices=[];
  const listReviews=Symbol('listReviews');
  const github={rest:{pulls:{listReviews,createReview:async(args)=>{created.push(args);return {data:{id:9}};}}},paginate:async(method,args)=>{assert.equal(method,listReviews);assert.equal(args.pull_number,number);return clone(reviews);}};
  const context={repo:{owner,repo},issue:{number}};
  const core={setOutput:(name,value)=>outputs[name]=value,notice:message=>notices.push(message)};
  const processMock={env:{
    REVIEWED_COMMIT:HEAD,REVIEWED_BASE:BASE,SAFE_TO_MERGE:'false',
    REVIEWBOT_MESSAGE:'No actionable findings.',MODEL_ID_B64:Buffer.from('kimi-k3').toString('base64'),
    GITHUB_RUN_ID:'101',GITHUB_RUN_ATTEMPT:'1',PULL_NUMBER:String(number),HEAD_SHA:HEAD,COMMAND:'review',
    RUNNER_TEMP:directory,...env,
  }};
  if (script === publishScript && !options.omitArtifact) writeReport(processMock.env, directory);
  const nodeRequire = (id) => {
    if (id === 'node:fs' || id === 'fs') return fs;
    throw new Error(`unexpected module ${id}`);
  };
  let thrown;
  try {
    await new AsyncFunction('github','context','core','process','Buffer','require',script)(github,context,core,processMock,Buffer,nodeRequire);
  } catch (error) {
    thrown = error;
  } finally {
    fs.rmSync(directory, {recursive: true, force: true});
  }
  return {outputs,created,notices,thrown};
}
const marker=`<!-- speedle-plus-reviewbot:${HEAD} -->`;
const eligibilityMarker=(base=BASE,status='eligible')=>`<!-- speedle-plus-reviewbot-merge:${HEAD}:${base}:${status} -->`;
function review(overrides={}) { return {id:8,user:{login:'github-actions[bot]'},commit_id:HEAD,state:'COMMENTED',body:marker+'\nDetailed review.',...overrides}; }
test('same-commit bot review deduplicates before model call',async()=>assert.equal((await executeReview(duplicateScript,[review()])).outputs.should_review,'false'));
test('same-commit bot review deduplicates before publish',async()=>assert.equal((await executeReview(publishScript,[review()])).created.length,0));
test('human copying a marker cannot suppress analysis',async()=>assert.equal((await executeReview(duplicateScript,[review({user:{login:'maintainer'}})])).outputs.should_review,'true'));
test('old commit marker cannot suppress current commit analysis',async()=>assert.equal((await executeReview(duplicateScript,[review({commit_id:OTHER,body:`<!-- speedle-plus-reviewbot:${OTHER} -->`})])).outputs.should_review,'true'));
test('new formal review is COMMENT bound to reviewed commit',async()=>{
  const result=await executeReview(publishScript,[]);assert.equal(result.created.length,1);assert.equal(result.created[0].event,'COMMENT');assert.equal(result.created[0].commit_id,HEAD);assert.ok(result.created[0].body.startsWith(marker+'\n'+eligibilityMarker(BASE,'ineligible')+'\n'));
});
for(const [name,overrides] of [['marker quoted in another review',{body:'Quoted old output:\n'+marker}],['marker on a different commit',{commit_id:OTHER}]]) {
  test(`${name} cannot suppress analysis`,async()=>assert.equal((await executeReview(duplicateScript,[review(overrides)])).outputs.should_review,'true'));
  test(`${name} cannot suppress publication`,async()=>assert.equal((await executeReview(publishScript,[review(overrides)])).created.length,1));
}
test('same-head same-base trusted eligible line restores cached merge eligibility',async()=>{
  const result=await executeReview(duplicateScript,[review({body:marker+'\n'+eligibilityMarker()+'\nDetailed review.'})]);
  assert.equal(result.outputs.should_review,'false');assert.equal(result.outputs.safe_to_merge,'true');
});
test('same-head cached eligibility for a different base cannot authorize merge',async()=>{
  const result=await executeReview(duplicateScript,[review({body:marker+'\n'+eligibilityMarker(OTHER)+'\nDetailed review.'})]);
  assert.equal(result.outputs.should_review,'false');assert.equal(result.outputs.safe_to_merge,'false');
});
test('trusted ineligible line overrides a model-quoted eligible marker',async()=>{
  const body=marker+'\n'+eligibilityMarker(BASE,'ineligible')+'\nQuoted model output:\n'+eligibilityMarker();
  const result=await executeReview(duplicateScript,[review({body})]);assert.equal(result.outputs.safe_to_merge,'false');
});
test('raw model no-findings verdict without trusted eligibility cannot authorize cached merge',async()=>{
  const result=await executeReview(duplicateScript,[review({body:marker+'\n<!-- reviewbot-verdict:no-actionable-findings -->'})]);assert.equal(result.outputs.safe_to_merge,'false');
});
test('eligible marker quoted below model text cannot authorize cached merge',async()=>{
  const result=await executeReview(duplicateScript,[review({body:marker+'\nModel text\n'+eligibilityMarker()})]);assert.equal(result.outputs.safe_to_merge,'false');
});
test('wrong-commit or human review cannot forge cached merge eligibility',async()=>{
  for(const overrides of [{commit_id:OTHER},{user:{login:'maintainer'}}]) {
    const result=await executeReview(duplicateScript,[review({body:marker+'\n'+eligibilityMarker()+'\nReview',...overrides})]);assert.equal(result.outputs.safe_to_merge,'false');
  }
});
test('publisher writes trusted eligible second line only from workflow output',async()=>{
  const result=await executeReview(publishScript,[],{SAFE_TO_MERGE:'true'});
  assert.ok(result.created[0].body.startsWith(marker+'\n'+eligibilityMarker()+'\n'));
});
test('model-supplied eligible marker remains beneath trusted ineligible second line',async()=>{
  const published=await executeReview(publishScript,[],{SAFE_TO_MERGE:'false',REVIEWBOT_MESSAGE:eligibilityMarker()});
  assert.ok(published.created[0].body.startsWith(marker+'\n'+eligibilityMarker(BASE,'ineligible')+'\n'+eligibilityMarker()));
  const cached=await executeReview(duplicateScript,[review({body:published.created[0].body})]);assert.equal(cached.outputs.safe_to_merge,'false');
});

test('long review publication preserves exact marker, commit and model within the limit',async()=>{
  const model = 'm'.repeat(200);
  const result=await executeReview(publishScript,[],{REVIEWBOT_MESSAGE:'x'.repeat(70000),MODEL_ID_B64:Buffer.from(model).toString('base64')});
  assert.equal(result.thrown, undefined);
  assert.equal(result.created.length,1);
  const body=result.created[0].body;
  assert.ok(body.length<=65000);
  assert.ok(body.startsWith(marker+'\n'));
  assert.ok(body.includes(`_Reviewed commit: \`${HEAD}\`_`));
  assert.ok(body.includes('_ReviewBot output was truncated'));
  assert.ok(body.endsWith(model + '`_'));
});
test('missing or invalid handoff publishes nothing', async () => {
  const missing = await executeReview(publishScript, [], {}, {omitArtifact: true});
  assert.equal(missing.created.length, 0);
  assert.match(missing.thrown.message, /no report published/);
  const oversized = await executeReview(publishScript, [], {MODEL_ID_B64: Buffer.from('m'.repeat(201)).toString('base64')});
  assert.equal(oversized.created.length, 0);
  assert.match(oversized.thrown.message, /no report published/);
});

const eligibilityStart = workflow.indexOf('          # Preserve the existing dependency-only merge contract conservatively.\n');
const eligibilityEnd = workflow.indexOf('          # The review text is sealed into an artifact. This flag is not review text.\n', eligibilityStart);
assert.ok(eligibilityStart>=0 && eligibilityEnd>eligibilityStart,'actual safe-to-merge block must exist');
const eligibilityScript=workflow.slice(eligibilityStart,eligibilityEnd).split('\n').map(line=>line.slice(10)).join('\n');
const safeMarker='<!-- reviewbot-verdict:no-actionable-findings -->';
const actionableMarker='<!-- reviewbot-verdict:actionable-findings -->';
function safeToMerge({inputTruncated=false,attempt=1,message=safeMarker}={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'reviewbot-automerge-'));
  const output=path.join(directory,'output');
  try {
    const result=spawnSync('bash',['-c','set -euo pipefail\n'+eligibilityScript],{encoding:'utf8',env:{...process.env,input_truncated:String(inputTruncated),attempt:String(attempt),review_message:message,GITHUB_OUTPUT:output}});
    assert.equal(result.status,0,result.stderr);
    return fs.readFileSync(output,'utf8').trim();
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
}
test('complete first-attempt exact no-findings verdict is eligible',()=>assert.equal(safeToMerge(),'safe_to_merge=true'));
test('truncated input review cannot authorize auto-merge',()=>assert.equal(safeToMerge({inputTruncated:true}),'safe_to_merge=false'));
test('reduced-context retry cannot authorize auto-merge',()=>assert.equal(safeToMerge({attempt:2}),'safe_to_merge=false'));
test('actionable verdict cannot authorize auto-merge',()=>assert.equal(safeToMerge({message:actionableMarker}),'safe_to_merge=false'));
test('contradictory markers cannot authorize auto-merge',()=>assert.equal(safeToMerge({message:safeMarker+'\n'+actionableMarker}),'safe_to_merge=false'));
test('missing verdict cannot authorize auto-merge',()=>assert.equal(safeToMerge({message:'No actionable findings.'}),'safe_to_merge=false'));
test('inexact verdict marker cannot authorize auto-merge',()=>assert.equal(safeToMerge({message:'Quoted: '+safeMarker}),'safe_to_merge=false'));

const configScript=shellFor('Check ReviewBot configuration');
const disabledScript=shellFor('Report disabled ReviewBot');
function checkConfig(env={}) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'reviewbot-config-'));
  const output=path.join(directory,'output');
  try {
    const clean={...process.env,ARK_API_KEY:'',DEEPSEEK_API_KEY:'',GITHUB_OUTPUT:output};
    delete clean.REVIEWBOT_PROVIDER;
    const result=spawnSync('bash',['-c',configScript],{encoding:'utf8',env:{...clean,...env}});
    return {status:result.status,stderr:result.stderr,output:fs.existsSync(output)?fs.readFileSync(output,'utf8').trim():''};
  } finally {fs.rmSync(directory,{recursive:true,force:true});}
}
test('configuration switch defaults to ark, selects deepseek secret, and rejects unknown providers',async()=>{
  assert.equal(checkConfig({ARK_API_KEY:'fixture-ark'}).output,'enabled=true');
  assert.equal(checkConfig({DEEPSEEK_API_KEY:'fixture-ds'}).output,'enabled=false');
  assert.equal(checkConfig({REVIEWBOT_PROVIDER:'deepseek',DEEPSEEK_API_KEY:'fixture-ds'}).output,'enabled=true');
  assert.equal(checkConfig({REVIEWBOT_PROVIDER:'deepseek',ARK_API_KEY:'fixture-ark'}).output,'enabled=false');
  const invalid=checkConfig({REVIEWBOT_PROVIDER:'other',ARK_API_KEY:'fixture-ark'});
  assert.notEqual(invalid.status,0);assert.match(invalid.stderr,/reason_code=invalid_provider/);
  const arkNotice=spawnSync('bash',['-c',disabledScript],{encoding:'utf8',env:{...process.env,REVIEWBOT_PROVIDER:'ark'}});
  assert.match(arkNotice.stdout,/ARK_API_KEY repository secret/);
  const dsNotice=spawnSync('bash',['-c',disabledScript],{encoding:'utf8',env:{...process.env,REVIEWBOT_PROVIDER:'deepseek'}});
  assert.match(dsNotice.stdout,/DEEPSEEK_API_KEY repository secret/);
  const published=await executeReview(publishScript,[],{MODEL_ID_B64:Buffer.from('deepseek-flash').toString('base64')});
  assert.match(published.created[0].body,/_Model ID: `deepseek-flash`_/);
  const dup=await executeReview(duplicateScript,[review()],{REVIEWBOT_PROVIDER:'deepseek'});
  assert.match(dup.notices[0],/skipping DeepSeek analysis/);
});
