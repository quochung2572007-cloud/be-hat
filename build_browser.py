"""Build a static, browser-only studio without any API endpoints."""
import base64
import hashlib
import io
from pathlib import Path
import shutil
import sys
import tarfile
from urllib.request import urlopen

from setup_model import install

ROOT = Path(__file__).resolve().parent
ORT = 'https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.22.0.tgz'
INTEGRITY = 'Ud/+EBo6mhuaQWt/OjaOk0iNWjXqJoeeMFr6xQEERZdIZH2OWpGzuujz7lfuOBjUa6TEE/sc4nb7Da5dNL34fg=='
SPLEETER = 'https://huggingface.co/csukuangfj/sherpa-onnx-spleeter-2stems-fp16/resolve/93ba771920ade509f8cbd6825b1a90856c797e08'
STEMS = {
    'vocals': '24cef84aedcd1fe87c0b743ef3370ad34dc1fabf6c9014d6128a75a538c7b668',
    'accompaniment': 'd14cea55793cc531a5875f5f4da08207d1c5ab9292e8e0099a104eecb014fcc0',
}


def install_spleeter(destination):
    for stem, expected in STEMS.items():
        target = destination / f'spleeter-{stem}.onnx'
        if target.is_file() and hashlib.sha256(target.read_bytes()).hexdigest() == expected:
            continue
        with urlopen(f'{SPLEETER}/{stem}.fp16.onnx', timeout=90) as response:
            weights = response.read()
        if hashlib.sha256(weights).hexdigest() != expected:
            raise ValueError(f'Spleeter {stem} checksum mismatch')
        target.write_bytes(weights)
    with urlopen('https://raw.githubusercontent.com/deezer/spleeter/master/LICENSE', timeout=30) as response:
        (destination / 'Spleeter-LICENSE.txt').write_bytes(response.read())


def build(destination):
    destination.mkdir(parents=True, exist_ok=True)
    install()
    install_spleeter(destination)
    for name in ('studio.js', 'mediabunny.mjs', 'Mediabunny-LICENSE.txt', 'browser-worker.mjs',
                 'harmony.mjs', 'separate.mjs', 'fast.mjs', 'vocals.onnx'):
        shutil.copyfile(ROOT / name, destination / name)
    page = (ROOT / 'index.html').read_text(encoding='utf-8')
    version = hashlib.sha256((ROOT / 'studio.js').read_bytes()).hexdigest()[:12]
    page = page.replace('<body>', '<body data-browser="1">').replace('src="/studio.js"', f'src="./studio.js?v={version}"')
    (destination / 'index.html').write_text(page, encoding='utf-8')
    (destination / '.nojekyll').touch()
    with urlopen(ORT, timeout=90) as response:
        archive = response.read()
    if base64.b64encode(hashlib.sha512(archive).digest()).decode() != INTEGRITY:
        raise ValueError('ONNX Runtime Web checksum mismatch')
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as package:
        for name in ('ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm',
                     'ort.webgpu.min.mjs', 'ort-wasm-simd-threaded.jsep.mjs', 'ort-wasm-simd-threaded.jsep.wasm'):
            (destination / name).write_bytes(package.extractfile('package/dist/' + name).read())
    with urlopen('https://raw.githubusercontent.com/microsoft/onnxruntime/v1.22.0/LICENSE', timeout=30) as response:
        (destination / 'ONNXRuntime-LICENSE.txt').write_bytes(response.read())


if __name__ == '__main__':
    build(Path(sys.argv[1]))
