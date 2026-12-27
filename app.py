import asyncio
import io
import os
import re
import secrets
import shutil
import tempfile
import time
import zipfile
from collections import OrderedDict
from threading import Lock
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import av
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, Response
from pydantic import BaseModel, Field

import audio
import delivery
import web

ROOT = Path(__file__).parent
CACHE = Path(os.getenv('BEHAT_CACHE', Path(tempfile.gettempdir()) / ('BeHat-web' if web.PUBLIC else 'BeHat-local')))
CACHE.mkdir(exist_ok=True)
DEMO = os.getenv('BEHAT_DEMO') == '1'
MAX_AUDIO_BYTES = (16 if DEMO else 512) * 1024**2
MAX_BYTES = MAX_AUDIO_BYTES if DEMO else 2 * 1024**3
TTL = max(60, int(os.getenv('BEHAT_TTL_SECONDS', '3600')))
jobs = {}
WORKERS = max(1, min(4, int(os.getenv('BEHAT_WORKERS', '2' if web.PUBLIC else '1'))))
pool = ThreadPoolExecutor(max_workers=WORKERS)
imports = pool if DEMO else ThreadPoolExecutor(max_workers=2)
MAX_ACTIVE = 12 if web.PUBLIC else 4
ACTIVE = ('uploading', 'queued', 'running')
analysis_cache = OrderedDict()
analysis_lock = Lock()
MAX_ANALYSES = 2 if web.PUBLIC else 1
intervals = {'3-tren': 3, '3-duoi': -3, '5-tren': 5, '5-duoi': -5, '8-tren': 8, '8-duoi': -8}


class Track(BaseModel):
    id: Literal['3-tren', '3-duoi', '5-tren', '5-duoi', '8-tren', '8-duoi']
    mode: Literal['scale', 'fixed']
    shift: int = Field(ge=-12, le=12)
    low: int = Field(ge=0, le=127)
    high: int = Field(ge=0, le=127)

    @property
    def interval(self):
        return intervals[self.id]


class Edit(BaseModel):
    start: float = Field(ge=0, le=300)
    end: float = Field(ge=0, le=300)
    key: int = Field(ge=-1, le=23)
    shift: int = Field(ge=-12, le=12)
    track: str = Field(max_length=10)


class Config(BaseModel):
    start: float = Field(ge=0, le=300)
    end: float = Field(ge=0, le=300)
    separate: bool
    key: int = Field(ge=-1, le=23)
    tracks: list[Track] = Field(min_length=1, max_length=6)
    edits: list[Edit] = Field(max_length=100)


class Cancelled(Exception):
    pass


class Job:
    def __init__(self, name, project=None, *, restored_id=None, owner=None):
        self.id = restored_id or secrets.token_hex(16)
        self.folder = CACHE / self.id
        self.folder.mkdir(exist_ok=restored_id is not None)
        self.project = project or self.id
        self.owner = jobs[project].owner if project else owner
        self.name = name
        self.state = 'queued'
        self.message = 'Đang chờ xử lý'
        self.result = None
        self.preview = None
        self.cancel = False
        self.touched = time.time()
        self.future = None
        jobs[self.id] = self

    def status(self, message=None):
        if self.cancel:
            raise Cancelled
        if message:
            self.message = message

    def run(self, operation):
        self.state = 'running'
        try:
            self.status()
            self.result = operation(self)
            self.status()
            self.message = 'Hoàn tất'
            self.state = 'done'
        except Cancelled:
            self.message = 'Đã hủy'
            self.state = 'cancelled'
        except ValueError as error:
            self.message = str(error) if str(error).startswith(('File', 'Cần', 'Thời lượng', 'Dữ liệu', 'Thiếu')) else 'Không thể xử lý tệp hoặc cấu hình đã chọn.'
            self.state = 'error'
        except Exception:
            self.message = 'Không thể xử lý. Kiểm tra định dạng, dung lượng đĩa hoặc mô hình tách giọng.'
            self.state = 'error'
        finally:
            self.touched = time.time()
            if self.state != 'done':
                shutil.rmtree(self.folder, ignore_errors=True)

    def submit(self, operation):
        self.state = 'queued'
        executor = imports if self.project == self.id else pool
        self.future = executor.submit(self.run, operation)
        return {'id': self.id}


def restore_source(token):
    # Cho phép tab đang mở tiếp tục tạo bè sau khi máy chủ khởi động lại.
    if web.PUBLIC or not re.fullmatch(r'[a-f0-9]{32}', token):
        return None
    path = CACHE / token / 'source.npy'
    if not path.is_file() or time.time()-path.stat().st_mtime > TTL:
        return None
    data = np.load(path, mmap_mode='r', allow_pickle=False)
    if data.ndim != 2 or data.shape[0] != 2 or data.shape[1] > audio.LIMIT*audio.SR:
        return None
    info = path.with_name('name.txt')
    name = info.read_text(encoding='utf8') if info.is_file() else 'Ban-hat'
    job = Job(name, restored_id=token)
    job.result = dict(name=name, duration=data.shape[1]/audio.SR, peaks=audio.peaks(data))
    job.state = 'done'
    job.message = 'Hoàn tất'
    return job


def get(token, ready=False):
    job = jobs.get(token)
    if not job:
        job = restore_source(token)
    if not job or job.cancel:
        raise HTTPException(404, 'Dự án đã bị xóa hoặc hết hạn.')
    if ready and job.state != 'done':
        raise HTTPException(409, 'Tác vụ chưa hoàn tất.')
    job.touched = time.time()
    if job.project in jobs:
        jobs[job.project].touched = job.touched
    return job


def drop_analysis(token):
    with analysis_lock:
        analysis_cache.pop(token, None)


def cached_analysis(source, key):
    with analysis_lock:
        entry = analysis_cache.get(source.id)
        if entry and entry[0] == key:
            analysis_cache.move_to_end(source.id)
            return entry[1]
    return None


def keep_analysis(source, key, prepared):
    if DEMO:
        return
    with analysis_lock:
        if source.cancel:
            return
        analysis_cache[source.id] = (key, prepared)
        analysis_cache.move_to_end(source.id)
        while len(analysis_cache) > MAX_ANALYSES:
            analysis_cache.popitem(last=False)


async def cleanup():
    while True:
        web.prune()
        active_projects = {j.project for j in list(jobs.values()) if j.state in ACTIVE}
        for token, job in list(jobs.items()):
            if job.state in ('cancelled', 'error') and time.time()-job.touched > TTL:
                jobs.pop(token, None)
        for folder in CACHE.iterdir():
            if not re.fullmatch(r'[a-f0-9]{32}', folder.name):
                continue
            job = jobs.get(folder.name)
            if job and job.project in active_projects:
                continue
            if time.time() - (job.touched if job else folder.stat().st_mtime) > TTL:
                jobs.pop(folder.name, None)
                drop_analysis(folder.name)
                await asyncio.to_thread(shutil.rmtree, folder, ignore_errors=True)
        await asyncio.sleep(60)


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(cleanup())
    yield
    task.cancel()
    for job in jobs.values():
        job.cancel = True
    analysis_cache.clear()


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)


@app.middleware('http')
async def access(request, call_next):
    if request.url.path == '/health' and (web.PUBLIC or request.client.host == '127.0.0.1'):
        return await call_next(request)
    return await web.guard(request, call_next, jobs)


@app.get('/health')
def health():
    if not DEMO and not audio.MODEL.is_file():
        raise HTTPException(503, 'Thiếu mô hình.')
    return {'status': 'ok'}


@app.get('/')
def index():
    page = (ROOT / 'index.html').read_text(encoding='utf-8')
    if web.PUBLIC:
        page = page.replace('<body>', f'<body data-hosted="1" data-ttl="{TTL}" data-demo="{int(DEMO)}">')
    return HTMLResponse(page)


@app.get('/studio.js')
def script():
    return FileResponse(ROOT / 'studio.js', media_type='text/javascript')


@app.get('/mediabunny.mjs')
def media_library():
    return FileResponse(ROOT / 'mediabunny.mjs', media_type='text/javascript')


@app.post('/source')
async def upload(request: Request, name: str, video: bool = False):
    if request.headers.get('content-type') != 'application/octet-stream':
        raise HTTPException(415, 'Cần gửi file âm thanh hoặc video.')
    limit = MAX_BYTES if video or Path(name).suffix.lower() in ('.mov', '.mp4', '.webm') else MAX_AUDIO_BYTES
    if web.PUBLIC:
        limit = MAX_AUDIO_BYTES
    if DEMO and int(request.headers.get('content-length', 0)) > limit:
        raise HTTPException(413, 'Bản dùng thử nhận tối đa 16 MB mỗi tệp.')
    if int(request.headers.get('content-length', 0)) > limit:
        raise HTTPException(413, 'Dung lượng gửi đến máy chủ vượt quá 512 MB.' if web.PUBLIC else 'Tệp vượt giới hạn 2 GB cho video hoặc 512 MB cho âm thanh.')
    if sum(j.state in ACTIVE for j in list(jobs.values())) >= MAX_ACTIVE:
        raise HTTPException(429, 'Hàng đợi đầy. Hãy thử lại sau.')
    sources = [j for j in list(jobs.values()) if j.project == j.id and j.state in (*ACTIVE, 'done')]
    if len(sources) >= (24 if web.PUBLIC else 8):
        raise HTTPException(429, 'Máy chủ đang bận. Hãy thử lại sau.')
    if web.PUBLIC and sum(j.owner == request.state.owner for j in sources) >= 3:
        raise HTTPException(429, 'Bạn đã có 3 dự án. Hãy xóa một dự án cũ trước khi tải thêm.')
    if shutil.disk_usage(CACHE).free < int(request.headers.get('content-length', 0)) + 1024**3:
        raise HTTPException(503, 'Máy chủ đang thiếu dung lượng. Hãy thử lại sau.')
    name = re.sub(r'[^\w .-]', '_', Path(name).stem)[:70] or 'Ban-hat'
    job = Job(name, owner=request.state.owner)
    job.state = 'uploading'
    path = job.folder / 'input'
    try:
        with path.open('wb') as file:
            async for block in request.stream():
                if file.tell()+len(block) > limit:
                    raise HTTPException(413, 'Tệp vượt giới hạn 16 MB.' if DEMO else 'Tệp vượt giới hạn 2 GB cho video hoặc 512 MB cho âm thanh.')
                file.write(block)
    except BaseException:
        jobs.pop(job.id, None)
        shutil.rmtree(job.folder, ignore_errors=True)
        raise

    def process(job):
        job.status('Giải mã âm thanh')
        try:
            data = audio.decode(path, job.status)
        except av.FFmpegError:
            raise ValueError('File hỏng hoặc định dạng không đọc được.')
        path.unlink()
        np.save(job.folder/'source.npy', data)
        (job.folder/'name.txt').write_text(name, encoding='utf8')
        return dict(name=name, duration=data.shape[1]/audio.SR, peaks=audio.peaks(data))
    return job.submit(process)


@app.post('/render/{token}')
async def render(token: str, config: Config):
    if DEMO and config.separate:
        raise HTTPException(422, 'Bản dùng thử dành cho giọng hát không có nhạc đệm.')
    source = get(token, True)
    if source.project != token or config.end > source.result['duration']+.00001 or config.end-config.start < .49:
        raise HTTPException(422, 'Chọn đoạn dài ít nhất 0,5 giây trong bản thu.')
    if len(set(t.id for t in config.tracks)) != len(config.tracks) or any(t.low > t.high for t in config.tracks):
        raise HTTPException(422, 'Kiểm tra lại bè và âm vực.')
    if any(e.start >= e.end or e.track not in ('all', *intervals) for e in config.edits):
        raise HTTPException(422, 'Đoạn chỉnh sửa không hợp lệ.')
    if sum(j.state in ACTIVE for j in list(jobs.values())) >= MAX_ACTIVE:
        raise HTTPException(429, 'Hàng đợi đầy.')
    if any(j.project == token and j.state in ACTIVE for j in list(jobs.values())):
        raise HTTPException(409, 'Dự án đang xử lý. Hãy đợi hoặc hủy tác vụ hiện tại.')
    if web.PUBLIC and any(j.owner == source.owner and j.project != j.id and j.state in ACTIVE for j in list(jobs.values())):
        raise HTTPException(429, 'Bạn đang tạo bè cho một dự án khác.')
    previous = sorted((j for j in jobs.values() if j.project == token and j.id != token and j.state == 'done'),
                      key=lambda j: j.touched)
    for old in previous[:-2]:
        jobs.pop(old.id, None)
        asyncio.create_task(asyncio.to_thread(shutil.rmtree, old.folder, ignore_errors=True))
    job = Job(source.name, token)

    def process(job):
        job.status('Cắt đoạn đã chọn')
        start = round(config.start*audio.SR)
        end = round(config.end*audio.SR)
        data = np.load(source.folder/'source.npy', mmap_mode='r')

        def make_mix(target, stop):
            segment = data[:, start:stop].copy()
            key = (start, stop, config.separate)
            prepared = cached_analysis(source, key)
            if prepared is not None:
                job.status('Dùng lại giọng và cao độ đã phân tích')
            else:
                voice = audio.separate(data, job.status, start, stop, source.folder) if config.separate else None
                prepared = audio.prepare(segment, config, job.status, voice)
                if stop == end:
                    keep_analysis(source, key, prepared)
            return audio.render(segment, config, target.folder, job.status, prepared=prepared)

        cached = cached_analysis(source, (start, end, config.separate)) is not None
        if config.separate and end-start > 25*audio.SR and not cached:
            job.status()
            short = Job(source.name, token)
            short.state = 'running'
            try:
                short.result = make_mix(short, start+10*audio.SR)
                short.state = 'done'
                short.message = 'Hoàn tất'
                job.preview = short.id
            except Exception:
                short.state = 'error'
                shutil.rmtree(short.folder, ignore_errors=True)
                raise
        return make_mix(job, end)
    return job.submit(process)


@app.get('/job/{token}')
def progress(token: str):
    job = get(token)
    return dict(state=job.state, message=job.message, result=job.result, preview=job.preview)


@app.get('/original/{token}')
def original(token: str):
    source = get(token, True)
    if source.project != token:
        raise HTTPException(404)
    samples = np.load(source.folder/'source.npy', mmap_mode='r')
    if web.PUBLIC:
        return Response(delivery.encode(np.int16(samples.T*32767), 'libopus'), media_type='audio/ogg')
    stream = io.BytesIO()
    audio.save(stream, samples)
    return Response(stream.getvalue(), media_type='audio/wav')


@app.post('/cancel/{token}')
async def cancel(token: str):
    job = get(token)
    if job.state in ACTIVE:
        job.cancel = True
        if job.future:
            await asyncio.shield(asyncio.wrap_future(job.future))
    elif job.state == 'done':
        if job.id == job.project:
            raise HTTPException(409, 'Hãy dùng Xóa dự án để xóa bản thu.')
        jobs.pop(token, None)
        await asyncio.to_thread(shutil.rmtree, job.folder, ignore_errors=True)
    return {}


@app.delete('/project/{token}')
async def delete(token: str):
    if token not in jobs:
        restore_source(token)
    if token in jobs and jobs[token].project != token:
        raise HTTPException(404, 'Không tìm thấy dự án.')
    group = [j for j in list(jobs.values()) if j.project == token]
    for job in group:
        job.cancel = True
    for job in group:
        if job.future:
            await asyncio.shield(asyncio.wrap_future(job.future))
    drop_analysis(token)
    for job in group:
        if job.folder.exists():
            try:
                await asyncio.to_thread(shutil.rmtree, job.folder)
            except FileNotFoundError:
                pass
            except OSError:
                raise HTTPException(409, 'Tệp đang được sử dụng. Hãy thử xóa lại sau vài giây.')
        jobs.pop(job.id, None)
    return {}


def stem(token, index):
    job = get(token, True)
    if 'tracks' not in job.result or not 0 <= index < len(job.result['tracks']):
        raise HTTPException(404)
    return job.folder/f'{index}.wav', f"{job.name}_{job.result['tracks'][index]['name']}.wav"


@app.get('/stem/{token}/{index}')
def download(token: str, index: int):
    path, name = stem(token, index)
    return FileResponse(path, filename=name, media_type='audio/wav')


@app.get('/listen/{token}/{index}')
def listen(token: str, index: int):
    path, _ = stem(token, index)
    return FileResponse(delivery.listening_copy(path), media_type='audio/ogg')


class Mix(BaseModel):
    levels: list[tuple[float, float]] = Field(min_length=1, max_length=8)
    format: Literal['wav', 'mp3']


@app.post('/mix/{token}')
def mix(token: str, config: Mix):
    job = get(token, True)
    if ('tracks' not in job.result or len(config.levels) != len(job.result['tracks'])
            or any(not 0 <= gain <= 1.2 for pair in config.levels for gain in pair)):
        raise HTTPException(422, 'Kiểm tra mức âm lượng và số track.')
    samples = delivery.mix(job.folder, config.levels)
    if config.format == 'mp3':
        return Response(delivery.encode(samples, 'libmp3lame'), media_type='audio/mpeg')
    output = io.BytesIO()
    audio.wavfile.write(output, audio.SR, samples)
    return Response(output.getvalue(), media_type='audio/wav')


@app.get('/zip/{token}')
def archive(token: str):
    job = get(token, True)
    if 'tracks' not in job.result:
        raise HTTPException(404)
    path = job.folder/'tracks.zip'
    if not path.exists():
        tmp = job.folder/f'{secrets.token_hex(8)}.tmp'
        with zipfile.ZipFile(tmp, 'w') as bundle:
            for i in range(len(job.result['tracks'])):
                bundle.write(*stem(token, i))
        os.replace(tmp, path)
    return FileResponse(path, filename=job.name+'_stems.zip')


@app.post('/mp3/{token}')
async def mp3(token: str, request: Request):
    job = get(token, True)
    if 'tracks' not in job.result or request.headers.get('content-type') != 'audio/wav':
        raise HTTPException(422, 'Cần bản mix WAV.')
    data = bytearray()
    async for block in request.stream():
        if len(data)+len(block) > (4_000_000 if DEMO else 54_000_000):
            raise HTTPException(413, 'Bản mix quá lớn.')
        data.extend(block)
    if len(data) < 44 or data[:4] != b'RIFF' or (len(data)-44)%4:
        raise HTTPException(422, 'Bản mix lỗi.')
    path = job.folder / f'{secrets.token_hex(8)}.mp3'

    def encode():
        with av.open(str(path), 'w') as output:
            stream = output.add_stream('libmp3lame', rate=audio.SR)
            stream.bit_rate = 256000
            pcm = np.frombuffer(data, dtype='<i2', offset=44)
            for start in range(0, len(pcm), 2304):
                frame = av.AudioFrame.from_ndarray(pcm[None, start:start+2304], format='s16', layout='stereo')
                frame.sample_rate = audio.SR
                for packet in stream.encode(frame):
                    output.mux(packet)
            for packet in stream.encode(None):
                output.mux(packet)
    await asyncio.to_thread(encode)
    return FileResponse(path, filename=job.name+'_mix.mp3', media_type='audio/mpeg')

