import unittest
from full_video_bridge import analyze_full

class BridgeTests(unittest.TestCase):
    def test_partial_is_not_completion(self):
        r=analyze_full('BV1xx411c7mD',call=lambda *args:{'status':'partial','completedSegments':1})
        self.assertFalse(r['ok']);self.assertNotIn('description',r)
    def test_complete_reports_real_audio_limitations(self):
        r=analyze_full('BV1xx411c7mD',call=lambda *args:{'status':'completed','report':'内容','visualTimelineComplete':True,'multimodalComplete':False,'segments':[],'audio':{'wholeTrack':False}})
        self.assertTrue(r['ok']);self.assertFalse(r['multimodalComplete']);self.assertEqual(r['mode'],'full_video_timeline')
    def test_invalid_bv_never_reaches_backend(self):
        with self.assertRaises(ValueError):analyze_full('https://127.0.0.1')
    def test_background_processing_is_not_a_viewing_receipt(self):
        ticks=iter([0,40]);r=analyze_full('BV1xx411c7mD',clock=lambda:next(ticks),call=lambda *args:{'status':'running','id':'id','phase':'transcribing'})
        self.assertEqual(r['status'],'processing');self.assertNotIn('description',r)


class RetryTests(unittest.TestCase):
    def test_retry_flag_is_only_sent_when_explicit(self):
        seen=[]
        def call(path,body=None):
            seen.append((path,body));return {'status':'failed','error':'fixture'}
        analyze_full('BV1234567890',call=call)
        analyze_full('BV1234567890',retry=True,call=call)
        self.assertEqual(seen[0][1],{'link':'BV1234567890'})
        self.assertEqual(seen[1][1],{'link':'BV1234567890','retry':True})
    def test_nonboolean_retry_is_rejected_before_request(self):
        for value in ['true',1,None]:
            with self.assertRaises(ValueError):analyze_full('BV1234567890',retry=value,call=lambda *args:self.fail('must not request'))

if __name__=='__main__':unittest.main()
