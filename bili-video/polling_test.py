"""Real Python bridge + Node task manager; only media/model operations are stubs."""
import asyncio, json, os, re, subprocess, tempfile, time, unittest, urllib.request
from pathlib import Path
from unittest.mock import patch
import full_video_bridge as bridge
from install_integration import changes

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = """import http from 'node:http';import {createFullJobs} from './bili-video/full.mjs';
let loads=0,asks=0,release;const kind=process.env.QA_CASE;
const jobs=createFullJobs({dataDir:process.env.QA_DATA,settings:()=>({fullEnabled:true}),load:async()=>{loads++;await new Promise(r=>release=r);if(kind==='failed')throw Error('fixture download failure');return {info:{duration:120,title:'fixture'},media:Buffer.from('fixture'),subtitleRows:[],audio:kind==='healthy'?Buffer.from('audio'):null,audioError:'fixture no audio'};},transcribe:async()=>({ok:true,duration:120,segments:[]}),extract:async(_bytes,plan)=>plan.times.map(at=>({data:'fixture',mediaType:'image/jpeg',at})),ask:async()=>{asks++;if(kind==='partial'&&asks===2)throw Error('fixture second segment failure');return 'fixture report';}});
const server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');let value;if(u.pathname==='/full/start'){let raw='';for await(const c of req)raw+=c;const b=JSON.parse(raw);value={ok:true,job:await jobs.start(b.link,{retry:b.retry===true})};}else if(u.pathname==='/full/job')value={ok:true,job:await jobs.status(u.searchParams.get('id'))};else if(u.pathname==='/release'){release();value={ok:true};}else value={loads};res.setHeader('content-type','application/json');res.end(JSON.stringify(value));}catch(e){res.end(JSON.stringify({ok:false,message:e.message}));}});
server.listen(0,'127.0.0.1',()=>console.log(server.address().port));process.on('SIGTERM',()=>{jobs.dispose();server.closeAllConnections();server.close(()=>process.exit(0));});"""

class PollingIntegrationTests(unittest.TestCase):
    def start_fixture(self, kind):
        data = tempfile.TemporaryDirectory(prefix='bili-polling-test-')
        self.addCleanup(data.cleanup)
        proc = subprocess.Popen(['node', '--input-type=module', '-e', SCRIPT], cwd=ROOT,
                                env={**os.environ, 'QA_DATA': data.name, 'QA_CASE': kind},
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        def stop():
            proc.terminate()
            try: proc.wait(timeout=5)
            except subprocess.TimeoutExpired: proc.kill(); proc.wait()
            proc.stdout.close(); proc.stderr.close()
        self.addCleanup(stop)
        base = f'http://127.0.0.1:{int(proc.stdout.readline().strip())}'
        p = patch.object(bridge, 'BASE', base); p.start(); self.addCleanup(p.stop)
        ticks = [0]
        def sleep(seconds): ticks[0] += seconds
        def analyze(**kwargs):
            return bridge.analyze_full('BV1234567890', sleep=sleep, clock=lambda: ticks[0], **kwargs)
        return Path(data.name), base, analyze

    def terminal_case(self, kind):
        data, base, analyze = self.start_fixture(kind)
        first = analyze(); self.assertEqual(first['status'], 'processing')
        urllib.request.urlopen(base+'/release').read()
        for _ in range(200):
            terminal = bridge.request('/full/job?id='+first['jobId'])
            if terminal['status'] != 'running': break
            time.sleep(.005)
        expected = kind if kind in ('partial','failed') else 'completed'
        self.assertEqual(terminal['status'], expected)
        second = analyze()
        if expected == 'completed':
            self.assertEqual(second['status'], 'analyzed')
            self.assertEqual(second['description'], 'fixture report')
            self.assertTrue(second['visualTimelineComplete'])
            self.assertEqual(second['multimodalComplete'], kind == 'healthy')
        else:
            self.assertFalse(second['ok']); self.assertEqual(second['status'], expected)
            self.assertIn('fixture', second['error']); self.assertNotIn('description', second)
            self.assertEqual(second['completedSegments'], 1 if kind == 'partial' else 0)
        self.assertEqual(bridge.request('/full/start', {'link':'BV1234567890'})['id'], first['jobId'])
        self.assertEqual(json.loads(urllib.request.urlopen(base+'/stats').read())['loads'], 1)
        self.assertEqual(len(json.loads((data/'usage.json').read_text())), 1)
        retry = analyze(retry=True)
        self.assertEqual(retry['status'], 'processing'); self.assertNotEqual(retry['jobId'], first['jobId'])
        self.assertEqual(json.loads(urllib.request.urlopen(base+'/stats').read())['loads'], 2)
        self.assertEqual(len(json.loads((data/'usage.json').read_text())), 2)

    def test_completed_without_audio_is_returned_and_only_explicit_retry_restarts(self): self.terminal_case('no-audio')
    def test_late_failure_is_returned_and_only_explicit_retry_restarts(self): self.terminal_case('failed')
    def test_late_partial_result_is_returned_and_only_explicit_retry_restarts(self): self.terminal_case('partial')
    def test_healthy_completion_is_returned_and_only_explicit_retry_restarts(self): self.terminal_case('healthy')
    def test_repoll_running_job_keeps_its_id_and_quota(self):
        data, base, analyze = self.start_fixture('no-audio')
        first, second = analyze(), analyze()
        self.assertEqual(first['status'], 'processing'); self.assertEqual(first['jobId'], second['jobId'])
        self.assertEqual(json.loads(urllib.request.urlopen(base+'/stats').read())['loads'], 1)
        self.assertEqual(len(json.loads((data/'usage.json').read_text())), 1)

    def test_generated_mcp_wrapper_preserves_guard_and_passes_explicit_retry(self):
        with tempfile.TemporaryDirectory(prefix='bili-template-test-') as folder:
            paths={k:Path(folder)/k for k in ('mcp','vendor','life','duty')}
            for k in ('mcp','vendor'): paths[k].write_text('_VISION_BVS_PER_RUN = set()\n')
            paths['life'].write_text("      + (cfg.visionEnabled\n        ? `👀 old`\n        : `off`)\n      + `⚠️ 它读不出来或写不进去`\nif (cfg.visionEnabled) list.push('bili_preview_vision')")
            paths['duty'].write_text('fixture charter')
            generated=changes(paths,None); self.assertEqual(generated['mcp'],generated['vendor'])
            seen=[]; guard=[None]
            scope={'os':os,'re':re,'json':json,'asyncio':asyncio,'tool':lambda:lambda f:f,'_guard':lambda _:guard[0]}
            exec(compile(generated['mcp'],'generated-mcp.py','exec'),scope)
            def analyze(bvid,**kwargs): seen.append((bvid,kwargs)); return {'ok':True}
            with patch.dict(os.environ,{'BILI_VISION_ENABLED':'1'}), patch.object(bridge,'analyze_full',analyze):
                asyncio.run(scope['bili_full_video']('BV1234567890'))
                asyncio.run(scope['bili_full_video']('BV1234567890',retry=True))
                self.assertEqual([v[1]['retry'] for v in seen],[False,True])
                guard[0]='GUARDED'; self.assertEqual(asyncio.run(scope['bili_full_video']('BV1234567890',retry=True)),'GUARDED'); self.assertEqual(len(seen),2)

if __name__=='__main__':unittest.main()
