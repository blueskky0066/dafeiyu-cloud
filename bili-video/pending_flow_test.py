import unittest,json,time,urllib.request
from pathlib import Path
import polling_test
from report_queue import ReportQueue
import full_video_bridge as bridge

class PendingFlow(unittest.TestCase):
    start_fixture=polling_test.PollingIntegrationTests.start_fixture
    def complete(self,base,first):
        with urllib.request.urlopen(base+'/release')as response:response.read()
        for _ in range(300):
            result=bridge.request('/full/job?id='+first['jobId'])
            if result['status']!='running':return result
            time.sleep(.005)
        self.fail('fixture did not complete')
    def test_next_cold_consumer_fetches_unacknowledged_report_without_second_work_or_charge(self):
        data,base,analyze=self.start_fixture('healthy');queue=ReportQueue(data/'consumer')
        first=analyze(queue=queue);self.assertEqual(first['status'],'processing');self.complete(base,first)
        reopened=ReportQueue(data/'consumer');second=bridge.pending_reports(queue=reopened)['reports'][0]
        self.assertEqual(second['status'],'analyzed');self.assertEqual(second['description'],'fixture report');self.assertEqual(second['jobId'],first['jobId'])
        self.assertEqual(bridge.pending_reports(queue=reopened)['reports'][0]['receipt'],first['receipt'])
        bridge.acknowledge_report(second['receipt'],second['jobId'],queue=reopened)
        self.assertEqual(bridge.pending_reports(queue=ReportQueue(data/'consumer'))['reports'],[])
        with urllib.request.urlopen(base+'/stats')as response:self.assertEqual(json.load(response)['loads'],1)
        self.assertEqual(len(json.loads((data/'usage.json').read_text())),1)
    def test_explicit_retry_and_old_receipt_do_not_close_new_generation(self):
        data,base,analyze=self.start_fixture('healthy');q=ReportQueue(data/'consumer')
        first=analyze(queue=q);self.complete(base,first);finished=bridge.pending_reports(queue=q)['reports'][0]
        newer=analyze(queue=q,retry=True)
        with self.assertRaises(ValueError):bridge.acknowledge_report(finished['receipt'],finished['jobId'],queue=q)
        self.assertNotEqual(newer['jobId'],finished['jobId']);self.assertEqual(q.pending()[0]['job_id'],newer['jobId'])
        self.assertEqual(len(json.loads((data/'usage.json').read_text())),2)
if __name__=='__main__':unittest.main()
