"""Build a local source download from Git-tracked files and pinned native inputs."""
import hashlib
import json
import os
import sys
from pathlib import Path
import subprocess
import tempfile
from concurrent.futures import ThreadPoolExecutor
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

os.chdir(Path(__file__).resolve().parents[1])
subprocess.run([sys.executable, 'tools/privacy_guard.py'], check=True)
subprocess.run(['node', 'tools/check-licenses.js'], check=True)
cache = Path('release/native')
cache.mkdir(parents=True, exist_ok=True)
manifest = json.loads(Path('frontend/licenses/native-sources.json').read_text())


def fetch(entry):
    url, digest = entry
    target = cache / url.rsplit('/', 1)[1]
    if not target.exists():
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            download = Path(tmp) / 'source'
            subprocess.run(['curl', '--proto', '=https', '--proto-redir', '=https',
                            '-fsSL', '--retry', '2', '--max-time', '240',
                            '-o', str(download), url], check=True)
            if hashlib.sha256(download.read_bytes()).hexdigest() != digest:
                raise ValueError(url)
            download.replace(target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
        raise ValueError(target)
    return target


files = subprocess.check_output(['git', 'ls-files', '-z']).decode().split('\0')[:-1]
allowed = {'.js', '.css', '.html', '.sql', '.json', '.md', '.txt', '.sh', '.py',
           '.png', '.ico', '.svg', '.wasm', '.webmanifest', '.yml', '.conf'}
special = {'LICENSE', '.env.example', '.gitattributes', '.gitignore', '.dockerignore',
           'Dockerfile.api', 'Dockerfile.web', 'Dockerfile.web-v3'}
for name in files:
    if name == 'docker-compose.v3.yml':
        # Materialize this tracked alias as a regular file even on Windows.
        continue
    path = Path(name)
    if (path.is_symlink() or not path.is_file() or path.resolve() != Path.cwd()/path
            or (path.name not in special and path.suffix not in allowed)
            or any(x in path.parts for x in ['node_modules', 'release', 'DataIGS', 'backups', '.igs-deploy'])):
        raise ValueError('Review source archive input ' + name)
with ThreadPoolExecutor(max_workers=4) as workers:
    inputs = list(workers.map(fetch, manifest))
with ZipFile('release/source.tmp', 'w', compression=ZIP_DEFLATED) as output:
    for name in files:
        output.write('docker-compose.yml' if name == 'docker-compose.v3.yml' else name, 'igs/' + name)
    for path in inputs:
        output.write(path, 'native/' + path.name, compress_type=ZIP_STORED)
Path('release/source.tmp').replace('release/igs-source.zip')
print('Built release/igs-source.zip with', len(files), 'tracked files and', len(inputs), 'native inputs')
