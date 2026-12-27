"""Compact listening copies and full-quality exports for the public server."""
from io import BytesIO
from pathlib import Path
import secrets

import av
import numpy as np
from scipy.io import wavfile

import audio


def encode(samples, codec):
    buffer = BytesIO()
    is_opus = codec == 'libopus'
    layout = 'mono' if samples.ndim == 1 else 'stereo'
    rate = 48000 if is_opus else audio.SR
    with av.open(buffer, 'w', format='ogg' if is_opus else 'mp3') as output:
        stream = output.add_stream(codec, rate=rate, layout=layout)
        stream.bit_rate = (96000 if layout == 'mono' else 160000) if is_opus else 256000
        converter = av.AudioResampler(format='s16', layout=layout, rate=rate)

        def write(frame):
            for packet in stream.encode(frame):
                output.mux(packet)

        for start in range(0, len(samples), 8192):
            block = samples[start:start+8192].reshape(1, -1)
            frame = av.AudioFrame.from_ndarray(block, format='s16', layout=layout)
            frame.sample_rate = audio.SR
            for ready in converter.resample(frame):
                write(ready)
        for ready in converter.resample(None):
            write(ready)
        write(None)
    return buffer.getvalue()


def listening_copy(path: Path):
    target = path.with_suffix('.ogg')
    if not target.exists():
        samples = wavfile.read(path, mmap=True)[1]
        payload = encode(samples, 'libopus')
        temp = path.with_suffix('.'+secrets.token_hex(8)+'.tmp')
        temp.write_bytes(payload)
        temp.replace(target)
    return target


def mix(folder, levels):
    length = wavfile.read(folder/'0.wav', mmap=True)[1].shape[0]
    samples = np.zeros((length, 2), dtype='f')
    for index, (left, right) in enumerate(levels):
        if not left and not right:
            continue
        stem = wavfile.read(folder/f'{index}.wav', mmap=True)[1]
        for c, gain in enumerate((left, right)):
            samples[:, c] += (stem if stem.ndim == 1 else stem[:, c])*gain
    peak = max(1, np.max(np.abs(samples))/29000)
    return np.rint(samples/peak).astype('<i2')

