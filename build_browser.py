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


def build(destination):
    destination.mkdir(parents=True, exist_ok=True)
    install()
    for name in ('studio.js', 'mediabunny.mjs', 'Mediabunny-LICENSE.txt', 'browser-worker.mjs',
                 'harmony.mjs', 'separate.mjs', 'vocals.onnx'):
        shutil.copyfile(ROOT / name, destination / name)
    page = (ROOT / 'index.html').read_text(encoding='utf-8')
    page = page.replace('<body>', '<body data-browser="1">').replace('src="/studio.js"', 'src="./studio.js"')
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
