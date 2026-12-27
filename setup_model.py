from pathlib import Path
from urllib.request import urlopen
import hashlib

MODEL = Path(__file__).with_name('vocals.onnx')
URL = 'https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Voc_FT.onnx'
DIGEST = '534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111'


def install():
    if MODEL.is_file() and hashlib.sha256(MODEL.read_bytes()).hexdigest() == DIGEST:
        print('MDX-Net Voc FT OK')
        return
    print('Downloading MDX-Net Voc FT (64 MiB)...')
    with urlopen(URL, timeout=60) as response:
        data = response.read(70*1024**2)
    if hashlib.sha256(data).hexdigest() != DIGEST:
        raise ValueError('Model checksum mismatch')
    temp = MODEL.with_suffix('.part')
    temp.write_bytes(data)
    temp.replace(MODEL)


if __name__ == '__main__':
    install()

