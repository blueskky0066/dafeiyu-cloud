"""Durable autonomous report receipts. No network, model or publication here."""
from pathlib import Path
import os, re, sqlite3, time, uuid, math

BV = re.compile(r'BV[0-9A-Za-z]{10}\Z')
UUID = re.compile(r'[a-f0-9-]{36}\Z')
TERMINAL = {'completed', 'partial', 'failed', 'interrupted'}

class ReportQueue:
    def __init__(self, home, *, clock=time.time):
        self.home = Path(home)
        self.path = self.home / 'autonomous-report-queue.sqlite'
        self.clock = clock

    def connect(self, *, write=False):
        if self.path.is_symlink():
            raise ValueError('报告回执文件不能是符号链接')
        if not self.path.exists():
            if not write:
                return None
            self.home.mkdir(parents=True, exist_ok=True, mode=0o700)
            try:
                fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                os.close(fd)
            except FileExistsError:
                pass
        if not self.path.is_file() or self.path.stat().st_size > 16 * 1024 * 1024:
            raise ValueError('报告回执文件无效或超过上限')
        con = sqlite3.connect(str(self.path) if write else self.path.resolve().as_uri() + '?mode=ro', timeout=5, uri=not write)
        con.row_factory = sqlite3.Row
        try:
            version = con.execute('PRAGMA user_version').fetchone()[0]
            if version not in (0, 1):
                raise ValueError('报告回执版本不兼容')
            if version == 0:
                if not write:
                    raise ValueError('报告回执尚未初始化或格式无效')
                con.execute('BEGIN IMMEDIATE')
                current_version = con.execute('PRAGMA user_version').fetchone()[0]
                if current_version == 0 and con.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchone():
                    raise ValueError('不是报告回执数据库')
                con.execute('CREATE TABLE IF NOT EXISTS reports (bvid TEXT PRIMARY KEY, job_id TEXT, receipt TEXT NOT NULL, retry INTEGER NOT NULL, wanted_after REAL NOT NULL, last_status TEXT NOT NULL, acked INTEGER NOT NULL DEFAULT 0, acked_job TEXT, updated REAL NOT NULL)')
                con.execute('CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
                con.execute('PRAGMA user_version=1')
                con.commit()
            if write:
                os.chmod(self.path, 0o600)
            return con
        except BaseException:
            con.close()
            raise

    def reserve(self, bvid, *, retry=False):
        if not BV.fullmatch(str(bvid)) or not isinstance(retry, bool):
            raise ValueError('报告请求参数无效')
        con = self.connect(write=True)
        try:
            con.execute('BEGIN IMMEDIATE')
            row = con.execute('SELECT * FROM reports WHERE bvid=?', (bvid,)).fetchone()
            if row and not retry and not row['acked']:
                con.commit()
                return dict(row)
            count = con.execute('SELECT count(*) FROM reports WHERE acked=0').fetchone()[0]
            if (not row or row['acked']) and count >= 64:
                raise ValueError('待取报告已达64项，请先处理旧任务')
            now = self.clock()
            receipt = str(uuid.uuid4())
            con.execute('INSERT INTO reports VALUES (?,?,?,?,?,?,0,?,?) ON CONFLICT(bvid) DO UPDATE SET job_id=NULL,receipt=excluded.receipt,retry=excluded.retry,wanted_after=excluded.wanted_after,last_status=excluded.last_status,acked=0,updated=excluded.updated',
                        (bvid, None, receipt, int(retry), now, 'waiting', row['acked_job'] if row else None, now))
            con.execute('DELETE FROM reports WHERE acked=1 AND bvid NOT IN (SELECT bvid FROM reports ORDER BY updated DESC LIMIT 128)')
            result = dict(con.execute('SELECT * FROM reports WHERE bvid=?', (bvid,)).fetchone())
            con.commit()
            return result
        finally:
            con.close()

    def attach(self, receipt, job, *, authoritative=False):
        if not UUID.fullmatch(str(job.get('id', ''))) or not BV.fullmatch(str(job.get('bvid', ''))):
            raise ValueError('后台任务身份无效')
        con = self.connect(write=True)
        try:
            con.execute('BEGIN IMMEDIATE')
            row = con.execute('SELECT * FROM reports WHERE receipt=?', (receipt,)).fetchone()
            if not row or row['bvid'] != job['bvid']:
                raise ValueError('报告回执已被后继请求替换')
            if row['last_status'] == 'abandoned':
                raise ValueError('待取回执已明确关闭；后台结果仍保留，不能写成已消费')
            if row['job_id'] and row['job_id'] != job['id']:
                raise ValueError('旧回执不能接管新任务')
            if not row['job_id'] and row['retry'] and not authoritative:
                from datetime import datetime
                started = datetime.fromisoformat(str(job.get('startedAt', '')).replace('Z', '+00:00')).timestamp()
                if started < row['wanted_after']:
                    raise ValueError('重试的实际身份尚未确认，不能复用旧任务')
            status = job.get('status')
            if status not in TERMINAL | {'running'}:
                raise ValueError('后台任务状态无效')
            acked = int(row['acked'] or (not row['retry'] and row['acked_job'] == job['id']))
            con.execute('UPDATE reports SET job_id=?,last_status=?,acked=?,updated=? WHERE receipt=?',
                        (job['id'], status, acked, self.clock(), receipt))
            con.commit()
            return dict(con.execute('SELECT * FROM reports WHERE receipt=?', (receipt,)).fetchone())
        finally:
            con.close()

    def pending(self, limit=2):
        if not isinstance(limit, int) or not 1 <= limit <= 20:
            raise ValueError('报告条数无效')
        con = self.connect()
        if con is None:
            return []
        try:
            return [dict(row) for row in con.execute('SELECT * FROM reports WHERE acked=0 ORDER BY updated,bvid LIMIT ?', (limit,))]
        finally:
            con.close()

    def acknowledge(self, receipt, job_id):
        con = self.connect(write=True)
        try:
            con.execute('BEGIN IMMEDIATE')
            row = con.execute('SELECT * FROM reports WHERE receipt=?', (str(receipt),)).fetchone()
            if not row or row['job_id'] != str(job_id) or row['last_status'] not in TERMINAL:
                raise ValueError('回执过期、身份不符或报告尚未到终态')
            con.execute('UPDATE reports SET acked=1,acked_job=job_id,updated=? WHERE receipt=?', (self.clock(), receipt))
            con.commit()
            return {'ok': True, 'alreadyAcknowledged': bool(row['acked'])}
        finally:
            con.close()

    def pending_bvids(self):
        con = self.connect()
        if con is None:
            return set()
        try:
            return {row[0] for row in con.execute('SELECT bvid FROM reports WHERE acked=0')}
        finally:
            con.close()

    def receipt(self, receipt):
        if not UUID.fullmatch(str(receipt)):
            raise ValueError('回执格式无效')
        con = self.connect()
        if con is None:
            raise ValueError('回执不存在')
        try:
            row = con.execute('SELECT * FROM reports WHERE receipt=?', (receipt,)).fetchone()
            if row is None:
                raise ValueError('回执已被后继请求替换')
            return dict(row)
        finally:
            con.close()

    def retire_waiting(self, receipt, *, expected_updated, expected_bvid):
        """Operator-only retirement of a tracking interest, never a job ACK/cancel.

        The caller must first verify that lookup found no backend record. CAS
        protects a concurrent attach, retry or reader update. A late accepted
        backend job is not cancelled/deleted; its report remains in the catalog.
        """
        if not UUID.fullmatch(str(receipt)) or not BV.fullmatch(str(expected_bvid)):
            raise ValueError('回执身份无效')
        if isinstance(expected_updated, bool) or not isinstance(expected_updated, (int, float)) or not math.isfinite(expected_updated):
            raise ValueError('回执版本无效')
        con = self.connect(write=True)
        try:
            con.execute('BEGIN IMMEDIATE')
            row = con.execute('SELECT * FROM reports WHERE receipt=?', (receipt,)).fetchone()
            if row is None or row['bvid'] != expected_bvid:
                raise ValueError('回执已被后继请求替换')
            if row['last_status'] == 'abandoned' and row['acked'] and row['job_id'] is None:
                con.commit()
                return {'ok': True, 'status': 'abandoned', 'alreadyRetired': True,
                        'backendTaskCancelled': False, 'reportAcknowledged': False}
            if row['updated'] != expected_updated or row['acked'] or row['job_id'] is not None or row['last_status'] != 'waiting' or row['retry']:
                raise ValueError('回执状态已变化或已有实际任务，未关闭')
            if self.clock() - row['wanted_after'] < 300:
                raise ValueError('请求登记尚不足5分钟，保留身份未确认的在途请求')
            con.execute("UPDATE reports SET last_status='abandoned',acked=1,updated=? WHERE receipt=?", (self.clock(), receipt))
            con.commit()
            return {'ok': True, 'status': 'abandoned', 'alreadyRetired': False,
                    'backendTaskCancelled': False, 'reportAcknowledged': False}
        finally:
            con.close()

    def defer(self, receipt):
        """Rotate unavailable entries without discarding their unacknowledged state."""
        con = self.connect(write=True)
        try:
            con.execute('UPDATE reports SET updated=? WHERE receipt=? AND acked=0', (self.clock(), str(receipt)))
            con.commit()
        finally:
            con.close()

    def metadata(self, key, value=None):
        con = self.connect(write=value is not None)
        if con is None:
            return None
        try:
            if value is not None:
                con.execute('INSERT INTO metadata VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', (key, str(value)))
                con.commit()
            row = con.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()
            return row[0] if row else None
        finally:
            con.close()
