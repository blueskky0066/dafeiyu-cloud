"""Fixed local speech transcription worker. No URLs, shell commands or model downloads."""
import json,sys,os
os.environ.setdefault('OMP_NUM_THREADS','1')
os.environ.setdefault('HF_HUB_OFFLINE','1')
from faster_whisper import WhisperModel

def main():
    if len(sys.argv)!=2 or not os.path.isfile(sys.argv[1]):
        raise ValueError('Expected one local audio file')
    model=WhisperModel('base',device='cpu',compute_type='int8',cpu_threads=1,num_workers=1,
                       download_root='/opt/bili-video-asr/models',local_files_only=True)
    segments,info=model.transcribe(sys.argv[1],beam_size=1,vad_filter=True,
                                   condition_on_previous_text=False,word_timestamps=False)
    rows=[]
    for s in segments:
        if s.no_speech_prob>0.8 and s.avg_logprob<-1:continue
        rows.append({'from':round(s.start,2),'to':round(s.end,2),'content':s.text.strip()})
        if len(rows)>10000:raise ValueError('Transcript exceeds segment limit')
    print(json.dumps({'ok':True,'duration':info.duration,'language':info.language,'segments':rows},ensure_ascii=False))

if __name__=='__main__':main()
