from pathlib import Path
from functools import lru_cache
from threading import Lock
import os
import numpy as np
import av
import parselmouth
from parselmouth.praat import call
from scipy import fft, ndimage, signal
from scipy.io import wavfile

SR = 44100
LIMIT = 20 if os.getenv('BEHAT_DEMO') == '1' else 300
TIME_ERROR = 'Thời lượng vượt quá 20 giây.' if LIMIT == 20 else 'Thời lượng vượt quá 5 phút.'
HOP = 441
NAMES = 'C C# D Eb E F F# G Ab A Bb B'.split()
SCALES = ([0, 2, 4, 5, 7, 9, 11], [0, 2, 3, 5, 7, 8, 10])
MODEL = Path(__file__).with_name('vocals.onnx')
model_init = Lock()


def decode(path, check):
    blocks = []
    length = 0
    with av.open(str(path)) as source:
        if not source.streams.audio:
            raise ValueError('File không có luồng âm thanh.')
        stream = source.streams.audio[0]
        if stream.duration and stream.duration * stream.time_base > LIMIT:
            raise ValueError(TIME_ERROR)
        converter = av.AudioResampler(format='fltp', layout='stereo', rate=SR)
        for frame in source.decode(stream):
            check()
            for block in converter.resample(frame):
                length += block.samples
                if length > LIMIT * SR:
                    raise ValueError(TIME_ERROR)
                blocks.append(block.to_ndarray())
        blocks.extend(f.to_ndarray() for f in converter.resample(None))
    if not blocks or length < SR // 2:
        raise ValueError('Cần ít nhất 0,5 giây âm thanh.')
    data = np.concatenate(blocks, axis=1)
    if not np.isfinite(data).all() or data.shape[1] > SR * LIMIT:
        raise ValueError('Dữ liệu âm thanh lỗi hoặc quá dài.')
    data *= .94 / max(.001, np.abs(data).max())
    return data


def save(path, data):
    wavfile.write(path, SR, np.round(np.clip(data.T, -1, 1) * 32767).astype('<i2'))


def peaks(data):
    samples = np.abs(np.atleast_2d(data)).max(axis=0)
    return np.round(np.maximum.reduceat(samples, np.arange(0, len(samples), 882)), 3).tolist()


@lru_cache(maxsize=1)
def model(cpu=False):
    import onnxruntime as ort
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, min(8, int(os.getenv('BEHAT_THREADS', '4'))))
    options.enable_mem_pattern = False
    options.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    options.log_severity_level = 3
    providers = ['CPUExecutionProvider']
    if not cpu and os.getenv('BEHAT_CPU') != '1':
        for name in ('CUDAExecutionProvider', 'DmlExecutionProvider'):
            if name in ort.get_available_providers():
                providers.insert(0, name)
                break
    try:
        return ort.InferenceSession(str(MODEL), options, providers=providers)
    except Exception:
        if len(providers) == 1:
            raise
        return model(True)


def separate(data, status, start=0, end=None, cache=None):
    """Tách theo lưới cố định của bản thu để dùng lại cả các đoạn giao nhau."""
    if not MODEL.exists():
        raise ValueError('Thiếu mô hình tách giọng. Chạy setup_model.py hoặc chọn bản thu sạch.')
    if end is None:
        end = data.shape[1]
    size, hop, frames = 7680, 1024, 256
    length = hop * (frames - 1)
    overlap = hop * 32
    step = length - overlap
    margin = overlap // 2
    window = signal.windows.hann(size, sym=False).astype('f')
    fade = np.sin(np.linspace(0, np.pi/2, overlap, dtype='f'))**2
    result = np.zeros((2, end-start), dtype='f')
    first = max(0, (start-margin)//step)
    last = (end+margin-1)//step
    for index in range(first, last+1):
        base = index*step-margin
        left = max(start, base)
        right = min(end, base+length)
        path = cache/f'voice-{index}.npy' if cache is not None else None
        progress = f'{(left-start)/SR:.1f}/{(end-start)/SR:.1f} giây'
        if path is not None and path.is_file():
            status('Dùng lại giọng đã tách · '+progress)
            voice = np.load(path, allow_pickle=False)
        else:
            # Hai tác vụ đầu tiên dùng chung một phiên suy luận, tránh nạp hai bản sao mô hình.
            with model_init:
                net = model()
            device = 'GPU' if net.get_providers()[0] != 'CPUExecutionProvider' else 'CPU'
            status(f'Tách giọng · {device} · {progress}')
            chunk = np.zeros((2, length), dtype='f')
            a, b = max(0, base), min(data.shape[1], base+length)
            chunk[:, a-base:b-base] = data[:, a:b]
            voice = separate_chunk(chunk, net, window, size, hop, frames)
            if index:
                voice[:, :overlap] *= fade
            voice[:, -overlap:] *= 1-fade
            status()
            if path is not None:
                temp = path.with_suffix('.part')
                with temp.open('wb') as file:
                    np.save(file, voice)
                temp.replace(path)
        result[:, left-start:right-start] += voice[:, left-base:right-base]
    return result


def separate_chunk(chunk, net, window, size, hop, frames):
    spectrum = signal.stft(chunk, window=window, nperseg=size, noverlap=size-hop,
                           padded=False)[2] * window.sum()
    features = np.stack((spectrum.real, spectrum.imag), axis=1).reshape(4, -1, frames)
    features = np.ascontiguousarray(features[None, :, :3072])
    features[:, :, :3] = 0
    try:
        result_net = net.run(None, {net.get_inputs()[0].name: features})[0][0]
    except Exception:
        if net.get_providers()[0] == 'CPUExecutionProvider':
            raise
        with model_init:
            if os.getenv('BEHAT_CPU') != '1':
                model.cache_clear()
                os.environ['BEHAT_CPU'] = '1'
            fallback = model(True)
        result_net = fallback.run(None, {fallback.get_inputs()[0].name: features})[0][0]
    spectrum[:] = 0
    spectrum[:, :3072] = (result_net[::2] + 1j * result_net[1::2]) / window.sum()
    return signal.istft(spectrum, window=window, nperseg=size, noverlap=size-hop)[1]


def reduce_bleed(data, voice, status):
    # Dùng tỷ lệ năng lượng của hai stem để giảm nhạc nền còn lẫn trong vocal.
    # Lọc cả hai kênh cùng một hệ số để giữ vị trí stereo của giọng hát.
    output = np.empty_like(voice)
    for start in range(0, voice.shape[1], SR*5):
        status('Giảm nhạc lọt vào giọng · '+str(start//SR)+' giây')
        end = min(start+SR*5, voice.shape[1])
        left = max(0, start-4096)
        section = slice(left, end+4096)
        parts = np.concatenate([voice[:, section], data[:, section]-voice[:, section]])
        spectrum = signal.stft(parts, nperseg=2048, noverlap=1536)[2]
        power = ndimage.gaussian_filter(np.mean(abs(spectrum.reshape(2, 2, *spectrum.shape[1:]))**2,
                                              axis=1), (0, 1.0, 2.0))
        ratio = power[0]/(power[0]+power[1]+1e-10)
        mask = .06 + .94*np.clip((ratio-.075)/.72, 0, 1)**1.4
        mask = ndimage.gaussian_filter(mask, (.7, 1.2))
        cleaned = signal.istft(spectrum[:2]*mask, nperseg=2048, noverlap=1536)[1]
        output[:, start:end] = cleaned[:, start-left:end-left]
    return output


def analyse_voice(mono, status):
    # Praat chọn đường cao độ liên tục qua nhiều khung, ưu tiên nốt có
    # chu kỳ rõ và hạn chế nhảy octave khi nhạc nền còn sót.
    status('Theo dõi cao độ theo câu hát')
    sound = parselmouth.Sound(mono.astype(float), sampling_frequency=SR)
    contour = sound.to_pitch_ac(time_step=.01, pitch_floor=75, pitch_ceiling=800,
                                voicing_threshold=.45, silence_threshold=.017,
                                octave_cost=.025, octave_jump_cost=.75, voiced_unvoiced_cost=.2)
    times = np.arange(len(mono)//HOP+1) / 100
    frame = np.clip(np.rint((times-contour.x1)/contour.dx).astype(int), 0, contour.n_frames-1)
    hz = contour.selected_array['frequency'][frame]
    voiced = hz > 0
    strength = contour.selected_array['strength'][frame]
    rms = np.sqrt(np.maximum(0, ndimage.uniform_filter1d(mono**2, HOP*3)[::HOP]))
    rms = np.pad(rms, (0, len(times)-len(rms)), mode='edge')
    voiced &= rms > max(.001, rms.max()*.011)
    midi = 69 + 12*np.log2(np.maximum(75, hz)/440)
    return sound, contour, midi, voiced, strength, rms


def pitch(mono, status):
    # YIN, cửa sổ 50 ms, bước 10 ms. Tính sai khác bằng tự tương quan FFT.
    low = signal.resample_poly(mono, 1, 3)
    width, lag = 735, 245
    padded = np.pad(low, (width//2, width))
    frames = np.lib.stride_tricks.sliding_window_view(padded, width)[::147][:len(mono)//HOP+1]
    pitch = np.zeros(len(frames))
    quality = np.zeros_like(pitch)
    rms = np.zeros_like(pitch)
    for start in range(0, len(frames), 384):
        status(f'Đo cao độ · {start//100}/{len(frames)//100} giây')
        batch = frames[start:start+384]
        rows = np.arange(len(batch))
        fft_batch = fft.rfft(batch, 1024)
        ac = fft.irfft(abs(fft_batch)**2)[:, :lag+1]
        power = np.cumsum(batch**2, axis=1)
        diff = power[:, -1:] + power[:, -1-lag:-1][:, ::-1] - power[:, :lag] - 2*ac[:, 1:]
        diff = np.maximum(diff, 0)
        yin = diff * np.arange(1, lag+1) / (np.cumsum(diff, axis=1) + 1e-12)
        valleys = (yin[:, 1:-1] <= yin[:, :-2]) & (yin[:, 1:-1] < yin[:, 2:])
        valleys[:, :15] = False
        good = valleys & (yin[:, 1:-1] < .18)
        i = np.where(good.any(axis=1), good.argmax(axis=1), np.where(
            valleys, yin[:, 1:-1], 2).argmin(axis=1)) + 1
        a, b, c = (yin[rows, i+j] for j in (-1, 0, 1))
        dest = slice(start, start+len(batch))
        pitch[dest] = 14700 / (i+1 + .5*(a-c)/np.maximum(1e-8, a+c-2*b))
        quality[dest] = 1-b
        rms[dest] = np.sqrt(power[:, -1]/width)
    valid = (quality > .65) & (rms > max(.001, rms.max()*.011))
    midi = 69 + 12*np.log2(np.maximum(pitch, 1)/440)
    center = ndimage.median_filter(midi, 5)
    midi = np.where(abs(abs(midi-center)-12) < 1.3, center, midi)
    midi = ndimage.median_filter(midi, 3)
    # Chỉ nối khoảng khuyết ngắn giữa hai nốt gần nhau và còn tín hiệu.
    # Nội suy đường cao độ, giữ nguyên mẫu thật của đoạn bị khuyết.
    for a, b in intervals(~valid):
        if a == 0 or b == len(valid) or b-a > 10:
            continue
        if abs(midi[a-1]-midi[b]) > 1.25 or np.min(rms[a:b]) < max(.001, .08*min(rms[a-1], rms[b])):
            continue
        if np.mean(quality[a:b]) < .48:
            continue
        midi[a:b] = np.linspace(midi[a-1], midi[b], b-a+2)[1:-1]
        valid[a:b] = True
    return midi, valid, quality, rms


def estimate(notes):
    if not len(notes):
        return 0, 0
    histogram = np.bincount(np.rint(notes).astype(int)%12, minlength=12)/len(notes)
    profiles = np.array([[6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
                         [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]])
    scores = np.array([histogram @ np.roll(p, k) for p in profiles for k in range(12)])
    best = scores.argmax()
    gap = np.sort(scores)[-1] - np.sort(scores)[-2]
    return int(best), int(min(100, 100 * gap * min(1, len(notes)/250)))


def intervals(mask):
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return list(zip(edges[::2], edges[1::2]))


def spans(mask, offset):
    return [[round(offset+a/100, 2), round(offset+b/100, 2)] for a, b in intervals(mask)]


def degrees(midi, key):
    scale = np.array(SCALES[key//12]) + key%12
    notes = (scale + np.arange(-2, 13)[:, None]*12).ravel()
    index = np.searchsorted(notes, midi)
    index -= (midi-notes[index-1] <= notes[index]-midi)
    return notes, index


def targets(midi, valid, track, key, edits, offset):
    time = offset + np.arange(len(midi))/100
    keys = np.full(len(midi), key)
    correction = np.zeros(len(midi))
    for edit in edits:
        if edit.track not in ('all', track.id):
            continue
        region = (time >= edit.start) & (time < edit.end)
        if edit.key != -1:
            keys[region] = edit.key
        correction[region] = edit.shift
    shift = np.full(len(midi), float(track.shift))
    if track.mode == 'scale':
        steps = {3: 2, 5: 4, 8: 7}[abs(track.interval)] * np.sign(track.interval)
        for k in np.unique(keys):
            region = keys == k
            notes, idx = degrees(midi[region], k)
            shift[region] = notes[idx+steps] - notes[idx]
    shift += correction
    desired = np.rint(midi) + shift
    octave = np.maximum(np.ceil((track.low-desired)/12), np.minimum(
        0, np.floor((track.high-desired)/12)))
    shift += 12 * octave
    allowed = (np.rint(midi)+shift >= track.low) & (np.rint(midi)+shift <= track.high)
    return shift, valid & allowed, spans(valid & (octave != 0) & allowed, offset)


def compensate(samples, midi, shift, status):
    # Bù suy hao hài cơ bản khi giãn khoảng cách giữa các xung.
    # Xử lý từng khối để bộ nhớ FFT không tăng theo độ dài bản thu.
    target = 440 * 2**((midi+shift-69)/12)
    down = np.clip(-shift/12, 0, 1)
    times = np.arange(len(midi))/100
    result = np.empty_like(samples)
    for start in range(0, len(samples), SR*5):
        status()
        stop = min(len(samples), start+SR*5)
        left = max(0, start-2048)
        segment = samples[left:stop+2048]
        freq, time, spec = signal.stft(segment, SR, nperseg=2048, noverlap=1536)
        time += left/SR
        f0 = np.interp(time, times, target)
        strength = np.interp(time, times, down)
        spec *= 1 + 4 * strength * np.exp(-((freq[:, None]/f0-1)/.35)**2)
        block = signal.istft(spec, SR, nperseg=2048, noverlap=1536)[1]
        result[start:stop] = block[start-left:stop-left]
    return result


def transpose(mono, midi, shift, voiced, quality, status):
    # TD-PSOLA: tái sử dụng chu kỳ thật tại vị trí gần nhất, không resample lời hát.
    out = np.zeros_like(mono)
    weight = np.zeros_like(mono)
    active = ndimage.binary_closing(voiced, np.ones(4))
    shift = ndimage.gaussian_filter1d(shift, .85)
    for a, b in intervals(active):
        status()
        if b-a < 3:
            continue
        start, end = a*HOP, min(len(mono), b*HOP)
        samples = np.arange(start, end)
        centers = np.arange(a, b)*HOP
        frequency = 440 * 2**((np.interp(samples, centers, midi[a:b])-69)/12)
        ratio = 2**(np.interp(samples, centers, shift[a:b])/12)
        source_phase = np.cumsum(frequency/SR)
        target_phase = np.cumsum(frequency*ratio/SR)
        source = np.interp(np.arange(.5, source_phase[-1], 1), source_phase, samples).astype(int)
        if len(source) < 2:
            continue
        # Căn pha từng chu kỳ theo đỉnh cục bộ để giảm nhiễu khi luyến.
        periods = np.rint(SR / frequency[source-start]).astype(int)
        for i, pos in enumerate(source):
            radius = periods[i]//4
            left = max(start, pos-radius)
            segment = mono[left:min(end, pos+radius+1)]
            source[i] = left + np.argmax(segment)
        dest = np.interp(np.arange(.5, target_phase[-1], 1), target_phase, samples).astype(int)
        indices = np.clip(np.searchsorted(source, dest), 1, len(source)-1)
        indices -= dest-source[indices-1] < source[indices]-dest
        for i, (pos, idx) in enumerate(zip(dest, indices)):
            if i % 1024 == 0:
                status()
            origin = source[idx]
            radius = periods[idx]
            left = min(radius, pos-start, origin-start)
            right = min(radius, end-pos, end-origin)
            window = .5+.5*np.cos(np.arange(-left, right)*np.pi/radius)
            out[pos-left:pos+right] += window * mono[origin-left:origin+right]
            weight[pos-left:pos+right] += window
    out /= np.maximum(weight, .85)
    if np.any(shift < 0):
        out = compensate(out, midi, shift, status)
    out = signal.sosfiltfilt(signal.butter(3, 35, 'highpass', fs=SR, output='sos'), out)
    out *= min(1, .94 / max(.001, np.abs(out).max()))
    strength = np.clip((quality-.46)*3.5, .35, 1)
    gain = ndimage.gaussian_filter1d(voiced.astype(float)*strength, 1.8)
    envelope = np.interp(np.arange(len(mono)), np.arange(len(gain))*HOP, gain)
    out *= envelope
    # Giữ một phần phụ âm và hơi thở gần nốt hữu thanh, không tạo xung cho chúng.
    nearby = ndimage.maximum_filter1d(voiced, size=19)
    unvoiced = nearby & ~voiced & (quality < .72)
    breath = np.interp(np.arange(len(mono)), np.arange(len(gain))*HOP,
                       ndimage.gaussian_filter1d(unvoiced.astype(float), 1.2))
    out += mono * breath * .23
    # Giảm phụ âm vô thanh, giữ im lặng tuyệt đối ở vùng không có tín hiệu.
    energy = ndimage.uniform_filter1d(mono**2, 441)
    out *= np.clip(energy / 1e-6, 0, 1)
    return out


def shift_voice(sound, contour, shift, voiced, status):
    # Chuyển cao độ bằng xung đồng bộ với chu kỳ thật của giọng.
    status('Căn chu kỳ giọng hát')
    pulses = call([sound, contour], 'To PointProcess (cc)')
    manipulation = call(sound, 'To Manipulation', .01, 75, 800)
    call([pulses, manipulation], 'Replace pulses')
    tier = call('Create PitchTier', 'Harmony', 0, sound.duration)
    times = contour.xs()
    frequency = contour.selected_array['frequency']
    changes = np.interp(times, np.arange(len(shift))/100, ndimage.gaussian_filter1d(shift, 1.3))
    target = frequency * 2**(changes/12)
    for i in np.flatnonzero(frequency > 0):
        if i % 128 == 0:
            status()
        call(tier, 'Add point', times[i], target[i])
    call([tier, manipulation], 'Replace pitch tier')
    status('Ghép và làm mượt giọng bè')
    result = call(manipulation, 'Get resynthesis (overlap-add)').values[0]
    if np.max(shift[voiced]) >= 10:
        # Khi nhân đôi tần số, ghép xung có thể tạo lệch DC và hụt năng lượng.
        # Lọc trước khi tính gain để thành phần DC không lấn giọng.
        filters = signal.butter(2, [65, 8500], btype='bandpass', fs=SR, output='sos')
        result = signal.sosfiltfilt(filters, result)
        reference = sound.values[0]
        source_power = ndimage.uniform_filter1d(reference**2, HOP*6)
        output_power = ndimage.uniform_filter1d(result**2, HOP*6)
        ratio = np.sqrt((source_power[::HOP]+1e-7)/(output_power[::HOP]+1e-7))
        level = ndimage.gaussian_filter1d(np.clip(ratio, .65, 2.2), 4)
        result *= np.interp(np.arange(len(result)), np.arange(len(level))*HOP, level)
    # Giữ phụ âm gần nốt hát, giảm phần vô thanh kéo dài để hạn chế nhạc lọt.
    active = ndimage.gaussian_filter1d(voiced.astype(float), 2.2)
    nearby = ndimage.maximum_filter1d(voiced, size=25)
    gain = .55*active+.45*ndimage.gaussian_filter1d(nearby.astype(float), 3)
    result *= np.interp(np.arange(len(result)), np.arange(len(gain))*HOP, gain)
    return result * min(1, .96/max(.001, np.abs(result).max()))


def prepare(data, config, status, voice=None):
    if voice is not None:
        if voice.shape != data.shape:
            raise ValueError('Dữ liệu giọng tách không khớp với đoạn đã chọn.')
    elif config.separate:
        status('Nạp mô hình tách giọng')
        voice = separate(data, status)
    if config.separate:
        voice = reduce_bleed(data, voice, status)
    else:
        voice = data
    mono = voice.mean(axis=0)
    sound, contour, midi, voiced, quality, rms = analyse_voice(mono, status)
    if config.separate:
        # Không tạo bè trên các nốt lẻ, quá ngắn và yếu so với phần nhạc nền.
        background = (data-voice).mean(axis=0)
        energy = ndimage.uniform_filter1d(background**2, HOP*5)
        backing_rms = np.sqrt(np.maximum(0, energy[::HOP]))
        voiced[:len(backing_rms)] &= rms[:len(backing_rms)] > .11*backing_rms
        for a, b in intervals(voiced):
            if b-a < 5 and np.mean(quality[a:b]) < .8:
                voiced[a:b] = False
    return voice, mono, sound, contour, midi, voiced, quality, rms


def render(data, config, folder, status, voice=None, prepared=None):
    offset = config.start
    if prepared is None:
        prepared = prepare(data, config, status, voice)
    voice, mono, sound, contour, midi, voiced, quality, rms = prepared
    key, confidence = estimate(midi[voiced])
    estimated = key
    if config.key != -1:
        key = config.key
    notes, idx = degrees(midi, key)
    outside = voiced & (abs(notes[idx] - np.rint(midi)) > .5)
    warnings = []
    uses_scale = any(t.mode == 'scale' and abs(t.interval) != 8 for t in config.tracks)
    if not np.any(voiced):
        warnings.append('Không phát hiện cao độ rõ. Các bè đã được tắt.')
    elif confidence < 45 and config.key == -1 and uses_scale:
        warnings.append('Giọng chưa chắc chắn. Hãy kiểm tra và chọn giọng thủ công.')
    if outside.sum() > voiced.sum()*.12 and uses_scale:
        warnings.append('Nhiều nốt ngoài thang âm. Bè dùng bậc gần nhất. Hãy chỉnh giọng từng đoạn.')
    for a in range(0, len(midi)-400, 400) if uses_scale else ():
        segment = midi[a:a+400][voiced[a:a+400]]
        candidate, certainty = estimate(segment)
        if certainty > 50 and candidate != key and (candidate%12-key%12)%12 not in (3, 9):
            warnings.append(f'Có thể đổi giọng gần {offset+a/100:.1f}s. Kiểm tra đoạn này.')
            break
    tracks = []
    def add(name, samples, changes=None):
        index = len(tracks)
        save(folder/f'{index}.wav', samples)
        tracks.append(dict(name=name, peaks=peaks(samples), octave=changes or []))
    add('Vocal', voice)
    if config.separate:
        add('Nhac-nen', data-voice)
    wide_analysis = None
    for track in config.tracks:
        status('Tạo bè · '+track.id)
        shift, allowed, changes = targets(midi, voiced, track, key, config.edits, offset)
        if np.any(voiced & ~allowed):
            warnings.append(f'{track.id} · Đã tắt nốt ngoài âm vực.')
        if not np.any(allowed):
            harmony = np.zeros_like(mono)
        elif np.min(shift[allowed]) <= -10:
            # Với quãng trầm lớn, bù năng lượng hài cơ bản bằng bộ ghép riêng.
            if wide_analysis is None:
                wide_analysis = pitch(mono, status)
            fallback, valid, strength, _ = wide_analysis
            wide_shift, wide_allowed, changes = targets(fallback, valid, track, key, config.edits, offset)
            harmony = transpose(mono, fallback, wide_shift, wide_allowed, strength, status)
        else:
            harmony = shift_voice(sound, contour, shift, allowed, status)
            if np.any(shift < -5):
                harmony = compensate(harmony, midi, shift, status)
        name = track.id if track.mode == 'scale' else f'{track.id}_{track.shift:+}st'
        add(name, np.clip(harmony, -.98, .98), changes)
    return dict(key=key, manual=config.key != -1, uses_scale=uses_scale, estimated=estimated,
                confidence=confidence, warnings=warnings, tracks=tracks,
                weak=spans(~voiced & (rms > .002), offset), start=offset,
                duration=data.shape[1]/SR, silent=spans(rms <= .002, offset))

