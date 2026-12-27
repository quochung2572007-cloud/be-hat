from pathlib import Path
from types import SimpleNamespace as NS
import tempfile
import numpy as np
from scipy.io import wavfile
import audio

def fixture(path):
    sr = audio.SR
    t = np.arange(sr)/sr
    sections = []
    for note in [60, 62, 64, 65, 67, 69, 71]:
        hz = 440*2**((note-69)/12)
        samples = .5*np.sin(2*np.pi*hz*t)+.2*np.sin(4*np.pi*hz*t)
        sections.append(samples*np.minimum(1, np.minimum(t, 1-t)*40))
    samples = np.concatenate([*sections, np.zeros(sr)])
    audio.save(path, np.stack([samples, samples]))

def frequency(data, index):
    section = data[index*44100+11025:index*44100+33075].astype(float)
    return np.argmax(abs(np.fft.rfft(section, 441000)))/10

def check():
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        fixture(folder/'test.wav')
        data = audio.decode(folder/'test.wav', lambda: None)
        tracks = [NS(id=str(i), interval=i, mode='scale', shift=0, low=0, high=127)
                  for i in [3, -3, 5, -5, 8, -8]]
        config = NS(start=0, key=0, tracks=tracks, edits=[], separate=False)
        result = audio.render(data, config, folder, lambda *s: None)
        assert result['duration'] == 8 and result['key'] == 0
        for i, expected in enumerate([[4,3,3,4,4,3,3],[-3,-3,-4,-3,-3,-4,-4],
                [7,7,7,7,7,7,6],[-7,-7,-7,-6,-7,-7,-7],[12]*7,[-12]*7], 1):
            stem = wavfile.read(folder/f'{i}.wav')[1]
            assert len(stem) == data.shape[1] and not stem[-40000:].any()
            for j in range(7):
                block = stem[j*44100:(j+1)*44100]
                assert np.flatnonzero(abs(block) > 100)[0] < 1200
            delta = [12*np.log2(frequency(stem,j)/frequency(data[0],j)) for j in range(7)]
            print(i, np.round(delta, 2))
            assert np.max(np.abs(np.subtract(delta, expected))) < .08
        tracks[0].mode = 'fixed'
        tracks[0].shift = 7
        tracks[0].low, tracks[0].high = 55, 67
        config.tracks = tracks[:1]
        result = audio.render(data, config, folder, lambda *s: None)
        assert result['tracks'][1]['octave']
        stem = wavfile.read(folder/'1.wav')[1]
        assert abs(frequency(stem, 0)-392) < 1
        assert abs(frequency(stem, 1)-220) < 1
        print('OK')

if __name__ == '__main__':
    check()

