"""Explicit tracking retirement: no new analysis, fake ACK or backend deletion."""
import unittest,tempfile,uuid,sqlite3
from unittest.mock import patch
from pathlib import Path
from report_queue import ReportQueue
from full_video_bridge import retire_unstarted,pending_reports
BV='BV1234567890'
class RetirementTests(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.home=Path(self.temp.name);self.ticks=[1000.];self.q=ReportQueue(self.home,clock=lambda:self.ticks[0]);self.row=self.q.reserve(BV);self.ticks[0]+=600
 def test_explicit_retirement_closes_only_waiting_interest_and_survives_cold_reopen(self):
  calls=[]
  def lookup(path,body=None):calls.append((path,body));return None
  r=retire_unstarted(self.row['receipt'],queue=self.q,call=lookup)
  self.assertTrue(r['ok']);self.assertFalse(r['reportAcknowledged']);self.assertFalse(r['backendTaskCancelled']);self.assertEqual(calls,[('/full/lookup?bvid='+BV,None)])
  cold=ReportQueue(self.home);self.assertEqual(cold.pending(),[]);saved=cold.receipt(self.row['receipt']);self.assertEqual(saved['last_status'],'abandoned');self.assertIsNone(saved['acked_job']);self.assertIsNone(saved['job_id']);self.assertFalse((self.home/'usage.json').exists())
  self.assertTrue(retire_unstarted(self.row['receipt'],queue=cold,call=lambda *_:self.fail('idempotent close must not request'))['alreadyRetired'])
 def test_running_completed_failed_and_old_retry_records_are_never_retired(self):
  for status in ['running','completed','failed','interrupted']:
   with self.subTest(status=status):
    job={'id':str(uuid.uuid4()),'bvid':BV,'status':status};before=self.q.receipt(self.row['receipt'])
    with self.assertRaises(ValueError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:job)
    self.assertEqual(self.q.receipt(self.row['receipt']),before)
  new=self.q.reserve(BV,retry=True);self.ticks[0]+=600
  with self.assertRaises(ValueError):retire_unstarted(new['receipt'],queue=self.q,call=lambda *_:self.fail('retry must refuse before lookup'))
 def test_timeout_recent_request_and_pause_preserve_the_pending_receipt(self):
  def timeout(*_):raise TimeoutError('synthetic')
  with self.assertRaises(TimeoutError):retire_unstarted(self.row['receipt'],queue=self.q,call=timeout)
  self.ticks[0]=1100
  with self.assertRaises(ValueError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None)
  self.assertEqual(len(self.q.pending()),1)
  (self.home/'.bili-duty-paused').touch()
  with self.assertRaises(ValueError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:self.fail('paused must not request'))
 def test_retry_attach_and_reader_update_during_lookup_cannot_be_closed_by_stale_snapshot(self):
  for change in ['retry','attach','defer','pause']:
   with self.subTest(change=change):
    # A separate fresh fixture for each independent ownership transition.
    q=ReportQueue(self.home/change,clock=lambda:self.ticks[0]);r=q.reserve(BV);self.ticks[0]+=600
    def lookup(*_):
     self.ticks[0]+=1
     if change=='retry':q.reserve(BV,retry=True)
     elif change=='attach':q.attach(r['receipt'],{'id':str(uuid.uuid4()),'bvid':BV,'status':'running'},authoritative=True)
     elif change=='defer':q.defer(r['receipt'])
     else:(q.home/'.bili-duty-paused').touch()
     return None
    with self.assertRaises(ValueError):retire_unstarted(r['receipt'],queue=q,call=lookup)
    self.assertEqual(len(q.pending()),1)
 def test_late_attach_does_not_turn_retired_tracking_into_acknowledged_backend_job(self):
  retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None);before=self.q.receipt(self.row['receipt'])
  with self.assertRaises(ValueError):self.q.attach(self.row['receipt'],{'id':str(uuid.uuid4()),'bvid':BV,'status':'completed'},authoritative=True)
  self.ticks[0]+=1;self.q.defer(self.row['receipt']);self.assertEqual(self.q.receipt(self.row['receipt']),before)
  newer=self.q.reserve(BV);self.assertNotEqual(newer['receipt'],self.row['receipt']);self.assertEqual(len(self.q.pending()),1)
  with self.assertRaises(ValueError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None)
 def test_bound_job_and_terminal_ack_are_separate_from_retirement(self):
  j={'id':str(uuid.uuid4()),'bvid':BV,'status':'completed'};self.q.attach(self.row['receipt'],j,authoritative=True)
  with self.assertRaises(ValueError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:self.fail('bound must not lookup'))
  self.assertTrue(self.q.acknowledge(self.row['receipt'],j['id'])['ok']);self.assertEqual(self.q.pending(),[])
 def test_invalid_inputs_and_lookup_fault_cannot_clear_valid_interest(self):
  for receipt in ['nope',str(uuid.uuid4())]:
   with self.assertRaises(ValueError):retire_unstarted(receipt,queue=self.q,call=lambda *_:self.fail('unknown must not lookup'))
  for version in [True,float('nan'),float('inf'),'1000']:
   with self.assertRaises(ValueError):self.q.retire_waiting(self.row['receipt'],expected_updated=version,expected_bvid=BV)
  self.assertEqual(len(self.q.pending()),1)
 def test_not_started_result_explains_it_is_not_acknowledgeable(self):
  r=pending_reports(queue=self.q,call=lambda *_:None)['reports'][0];self.assertEqual(r['status'],'not_started');self.assertNotIn('jobId',r);self.assertIn('不能调用ACK',r['notice']);self.assertEqual(len(self.q.pending()),1)
 def test_write_failure_preserves_receipt_and_explicit_retry_can_finish_retirement(self):
  original=self.q.connect
  def readonly(*args,**kwargs):
   con=original(*args,**kwargs);con.execute('PRAGMA query_only=ON');return con
  with patch.object(self.q,'connect',readonly):
   with self.assertRaises(sqlite3.OperationalError):retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None)
  self.assertEqual(self.q.receipt(self.row['receipt']),self.row)
  self.assertTrue(retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None)['ok'])
 def test_other_consumed_reports_and_existing_usage_file_are_preserved(self):
  other='BV0987654321';r=self.q.reserve(other);j={'id':str(uuid.uuid4()),'bvid':other,'status':'completed'}
  self.q.attach(r['receipt'],j,authoritative=True);self.q.acknowledge(r['receipt'],j['id']);before=self.q.receipt(r['receipt'])
  (self.home/'usage.json').write_bytes(b'preserve existing usage ledger')
  retire_unstarted(self.row['receipt'],queue=self.q,call=lambda *_:None)
  self.assertEqual(self.q.receipt(r['receipt']),before);self.assertEqual((self.home/'usage.json').read_bytes(),b'preserve existing usage ledger')
if __name__=='__main__':unittest.main()
