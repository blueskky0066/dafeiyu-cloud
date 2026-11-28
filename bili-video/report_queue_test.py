import unittest, tempfile, sqlite3, json, uuid
from pathlib import Path
from report_queue import ReportQueue
from full_video_bridge import analyze_full, pending_reports, acknowledge_report, ledger_view
BV='BV1234567890'
def job(status='running',id=None):
    return {'id':id or str(uuid.uuid4()),'bvid':BV,'status':status,'phase':'fetching','startedAt':'2026-11-06T00:00:00Z',
            'visualTimelineComplete':status=='completed','multimodalComplete':status=='completed','report':'WHOLE_TAIL_REPORT'if status=='completed'else None,
            'duration':492,'audio':{'wholeTrack':True},'segments':[{'frameTimes':[480,490]}]}
class QueueTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.home=Path(self.temp.name);self.queue=ReportQueue(self.home)
    def test_receipt_survives_cold_reopen_and_requires_explicit_terminal_ack(self):
        j=job();row=self.queue.reserve(BV);self.queue.attach(row['receipt'],j,authoritative=True)
        reopened=ReportQueue(self.home);self.assertEqual(reopened.pending()[0]['job_id'],j['id'])
        with self.assertRaises(ValueError):reopened.acknowledge(row['receipt'],j['id'])
        j.update(status='completed');reopened.attach(row['receipt'],j);self.assertEqual(len(reopened.pending()),1)
        self.assertTrue(reopened.acknowledge(row['receipt'],j['id'])['ok']);self.assertEqual(reopened.pending(),[])
        self.assertTrue(reopened.acknowledge(row['receipt'],j['id'])['alreadyAcknowledged'])
    def test_old_ack_and_late_result_cannot_close_or_replace_explicit_retry(self):
        first=self.queue.reserve(BV);old=job('completed');self.queue.attach(first['receipt'],old,authoritative=True)
        newer=self.queue.reserve(BV,retry=True);new=job();self.queue.attach(newer['receipt'],new,authoritative=True)
        for action in [lambda:self.queue.acknowledge(first['receipt'],old['id']),lambda:self.queue.attach(first['receipt'],old)]:
            with self.assertRaises(ValueError):action()
        self.assertEqual(self.queue.pending()[0]['job_id'],new['id'])
    def test_duplicate_reservation_reuses_receipt_and_acknowledged_cache_does_not_requeue(self):
        r=self.queue.reserve(BV);self.assertEqual(self.queue.reserve(BV)['receipt'],r['receipt']);j=job('completed');self.queue.attach(r['receipt'],j,authoritative=True);self.queue.acknowledge(r['receipt'],j['id'])
        newer=self.queue.reserve(BV);self.queue.attach(newer['receipt'],j,authoritative=True);self.assertEqual(self.queue.pending(),[])
    def test_corrupt_store_fails_before_backend_start(self):
        self.queue.path.write_text('not sqlite');called=[]
        with self.assertRaises(sqlite3.DatabaseError):analyze_full(BV,queue=self.queue,call=lambda *args:called.append(args))
        self.assertEqual(called,[]);self.assertEqual(self.queue.path.read_text(),'not sqlite')
    def test_injected_backend_work_is_never_restarted_by_pending_reader(self):
        r=self.queue.reserve(BV);j=job();self.queue.attach(r['receipt'],j,authoritative=True);calls=[]
        def call(path,body=None):calls.append((path,body));return {**j,'status':'completed','report':'WHOLE_TAIL_REPORT','visualTimelineComplete':True}
        out=pending_reports(call=call,queue=self.queue);self.assertEqual(out['reports'][0]['description'],'WHOLE_TAIL_REPORT');self.assertEqual(len(self.queue.pending()),1)
        self.assertTrue(all(path.startswith('/full/job?')and body is None for path,body in calls))
    def test_legacy_unfinished_row_recovers_existing_report_without_start_or_ledger_overwrite(self):
        text='| 日期 | BV | 标题 | UP | 状态 |\n| 2026-11-06 | '+BV+' | fixture | author | 跳过（分析未完成+未登录未核验） |\n'
        (self.home/'seen.md').write_text(text);j=job('completed');calls=[]
        def call(path,body=None):calls.append(path);return j
        out=pending_reports(call=call,queue=self.queue);self.assertEqual(out['reports'][0]['status'],'analyzed');self.assertTrue(all('/full/start'not in p for p in calls));self.assertEqual((self.home/'seen.md').read_text(),text)
        self.assertNotIn(BV,ledger_view(text,queue=self.queue,call=call));self.queue.acknowledge(out['reports'][0]['receipt'],j['id']);self.assertIn(BV,ledger_view(text,queue=self.queue,call=call))
    def test_missing_backend_task_is_not_created_or_falsely_completed(self):
        self.queue.reserve(BV);calls=[]
        def call(path,body=None):calls.append(path);return None
        out=pending_reports(call=call,queue=self.queue);self.assertEqual(out['reports'][0]['status'],'not_started');self.assertEqual(len(self.queue.pending()),1);self.assertTrue(all('/lookup?'in x for x in calls))
    def test_failed_terminal_remains_failure_and_can_be_acknowledged_without_retry(self):
        row=self.queue.reserve(BV);j=job('failed');self.queue.attach(row['receipt'],j,authoritative=True)
        out=pending_reports(call=lambda *args:j,queue=self.queue)['reports'][0];self.assertFalse(out['ok']);self.assertNotIn('description',out)
        acknowledge_report(row['receipt'],j['id'],queue=self.queue);self.assertEqual(self.queue.pending(),[])
    def test_pause_during_reservation_prevents_backend_start(self):
        calls=[];original=self.queue.reserve
        def reserve(*args,**kwargs):
            row=original(*args,**kwargs);(self.home/'.bili-duty-paused').write_text('paused');return row
        self.queue.reserve=reserve
        with self.assertRaises(ValueError):analyze_full(BV,queue=self.queue,call=lambda *args:calls.append(args))
        self.assertEqual(calls,[]);self.assertEqual(len(self.queue.pending()),1)
    def test_pause_after_poll_wait_stops_the_next_request(self):
        calls=[];j=job();ticks=[0]
        def call(*args):calls.append(args);return j
        def sleep(n):ticks[0]+=n;(self.home/'.bili-duty-paused').write_text('paused')
        with self.assertRaises(ValueError):analyze_full(BV,queue=self.queue,call=call,sleep=sleep,clock=lambda:ticks[0])
        self.assertEqual(len(calls),1);self.assertEqual(self.queue.pending()[0]['last_status'],'running')
    def test_queue_limit_and_permissions(self):
        for n in range(64):self.queue.reserve('BV'+str(n).zfill(10))
        with self.assertRaises(ValueError):self.queue.reserve('BV9999999999')
        self.assertEqual(len(self.queue.pending_bvids()),64);self.assertEqual(self.queue.path.stat().st_mode&0o777,0o600)
    def test_unavailable_old_entry_rotates_without_dropping_it(self):
        ticks=[1];q=ReportQueue(self.home,clock=lambda:ticks[0]);old=q.reserve(BV);ticks[0]=2;q.reserve('BV1234567891');ticks[0]=3;q.defer(old['receipt'])
        self.assertEqual(q.pending(1)[0]['bvid'],'BV1234567891');self.assertEqual(len(q.pending()),2)
    def test_two_cold_processes_share_one_durable_reservation(self):
        import subprocess,sys
        code="import sys;sys.path.insert(0,sys.argv[1]);from report_queue import ReportQueue;print(ReportQueue(sys.argv[2]).reserve('BV1234567890')['receipt'])"
        args=[sys.executable,'-B','-c',code,str(Path(__file__).parent),str(self.home)]
        processes=[subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)for _ in range(2)]
        receipts=[]
        for process in processes:
            out,error=process.communicate(timeout=15);self.assertEqual(process.returncode,0,error);receipts.append(out.strip())
        self.assertEqual(len(set(receipts)),1);self.assertEqual(len(self.queue.pending()),1)
    def test_unknown_sqlite_file_and_symlink_refused(self):
        with sqlite3.connect(self.queue.path)as con:con.execute('CREATE TABLE unrelated(value TEXT)')
        with self.assertRaises(ValueError):self.queue.reserve(BV)
        self.queue.path.unlink();target=self.home/'target';target.write_text('preserve');self.queue.path.symlink_to(target)
        with self.assertRaises(ValueError):self.queue.reserve(BV)
        self.assertEqual(target.read_text(),'preserve')
if __name__=='__main__':unittest.main()
