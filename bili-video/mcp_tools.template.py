_FULL_BVS_PER_RUN = set()
_PENDING_BVS_PER_RUN = set()

@tool()
async def bili_full_video(bvid: str, retry: bool = False):
    """按全时间轴抽样并转写语音；processing跨轮保留，显式retry才重做/扣新额度。"""
    if (e := _guard('bili_full_video')): return e
    if os.environ.get('BILI_VISION_ENABLED') != '1':
        return json.dumps({'ok':False,'error':'视频分析已关闭'},ensure_ascii=False)
    if not re.fullmatch(r'BV[0-9A-Za-z]{10}',str(bvid or '')):
        return json.dumps({'ok':False,'error':'BV号格式错误'},ensure_ascii=False)
    if bvid not in _FULL_BVS_PER_RUN and len(_FULL_BVS_PER_RUN)>=2:
        return json.dumps({'ok':False,'status':'round_limit','error':'本轮最多完整分析2条视频'},ensure_ascii=False)
    _FULL_BVS_PER_RUN.add(bvid)
    try:
        from full_video_bridge import analyze_full
        return json.dumps(await asyncio.to_thread(analyze_full,bvid,retry=retry,track=True),ensure_ascii=False)
    except Exception:
        return json.dumps({'ok':False,'status':'unavailable','error':'完整视频后台或待取回执不可用，未完成观看；不自动重做'},ensure_ascii=False)

@tool()
async def bili_pending_reports():
    """每轮先续取最多两份过去未确认的完整报告，不新建任务/下载/调用模型；终态读完后确认回执。"""
    if (e := _guard('bili_pending_reports')): return e
    if os.environ.get('BILI_VISION_ENABLED') != '1':
        return json.dumps({'ok':False,'error':'视频分析已关闭'},ensure_ascii=False)
    if len(_PENDING_BVS_PER_RUN)>=2:
        return json.dumps({'ok':True,'reports':[],'round_limit':True},ensure_ascii=False)
    try:
        from full_video_bridge import pending_reports
        result=await asyncio.to_thread(pending_reports,limit=2)
        selected=[]
        for row in result.get('reports',[]):
            bv=row.get('bvid')
            if bv not in _PENDING_BVS_PER_RUN and len(_PENDING_BVS_PER_RUN)>=2:continue
            _PENDING_BVS_PER_RUN.add(bv);selected.append(row)
        result['reports']=selected
        return json.dumps(result,ensure_ascii=False)
    except Exception:
        return json.dumps({'ok':False,'error':'待取报告存储或后台暂不可用；没有启动新分析'},ensure_ascii=False)

@tool()
async def bili_full_video_ack(receipt: str, job_id: str):
    """读到报告或失败终态后，以receipt和返回的jobId（参数job_id）确认已接收；不发布、不重做。"""
    if (e := _guard('bili_full_video_ack')): return e
    if os.environ.get('BILI_VISION_ENABLED') != '1':
        return json.dumps({'ok':False,'error':'视频分析已关闭'},ensure_ascii=False)
    try:
        from full_video_bridge import acknowledge_report
        return json.dumps(await asyncio.to_thread(acknowledge_report,receipt,job_id),ensure_ascii=False)
    except Exception:
        return json.dumps({'ok':False,'error':'回执无效、过期或尚未到终态；未确认后继任务'},ensure_ascii=False)
