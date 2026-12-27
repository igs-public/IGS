"""Local checks for private inventory files, credentials and identifying metadata."""
import getpass
import hashlib
import io
import os
from pathlib import Path
import platform
import re
import socket
import subprocess
import sys
import tarfile
import tempfile
import zipfile

def git(*args):
    return subprocess.check_output(['git', *args])

def digest(data):
    return hashlib.sha256(data).hexdigest()

EMAIL = re.compile(rb'[\w.+-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}', re.I)
PASSWORD = re.compile(rb"""(?i)\b(?:password|passwd|pwd|secret|token|api[_-]?key|[\w]+_(?:password|secret|token))['"]?\s*[:=]\s*(?:['"]([^'"\r\n]{3,})['"]|([^\s,'";}]+))""")
LOCATION = re.compile(rb"""(?:/(?:Users|home)/[^/\s]+/|[A-Za-z]:[\\/]+Users[\\/]+|\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b)""")
PRIVATE = re.compile(r'''(?ix)(?:^|/)(?:\.igs-deploy|DataIGS|node_modules|backups?|test-results|release|\.ssh|\.aws|\.idea|\.vscode|\.DS_Store|\.npmrc|\.netrc|builder-debug\.yml|token\.txt|[^/]*password[^/]*\.txt|\.env(?!\.example$)(?:\..*)?|[^/]+\.(?:env|p12|pfx|pem|key|ttx|csv|xlsx?|sqlite3?|db3?|igsbackup|bak|log|zip|tar|gz|7z|dmg|exe)(?:[-.].*)?)(?:/|$)''')
def literals(data):
    for assignment in re.finditer(rb'(?im)^[ \t]*(?:export[ \t]+)?(?:[a-z0-9_]+_)?(?:password|passwd|token|secret|api_key)[ \t]*=[ \t]*([a-z0-9_.!/@+-]{3,})[ \t]*$',data):
        yield assignment[1]
    for match in PASSWORD.finditer(data):
        quoted, plain = match.groups()
        if quoted and not quoted.startswith((b'$', b'{{')):
            yield quoted
        elif plain and (plain[:1].isdigit() or re.search(rb'[A-Z_]{3,}=',match[0])):
            if not plain.startswith(b'$'):
                yield plain
def history(refs):
    names = {}
    for ref in git('rev-list',*refs).splitlines():
        for row in git('ls-tree','-rz',ref).split(b'\0')[:-1]:
            meta,name=row.split(b'\t',1)
            names.setdefault(meta.split()[-1],set()).add(name.decode())
    return names

def blobs(names):
    raw = subprocess.check_output(['git','cat-file','--batch'],input=b''.join(i+b'\n' for i in names))
    offset=0
    while offset<len(raw):
        end=raw.index(b'\n',offset)
        sha,kind,size=raw[offset:end].split()
        offset=end+int(size)+2
        for name in names[sha]:
            yield name,raw[end+1:offset-1]

ROOT = Path(__file__).resolve().parent
COMMON = Path(git('rev-parse','--git-common-dir').decode().strip()).resolve()
CACHE = COMMON/'igs-privacy'
EXE = CACHE/('gitleaks.exe' if os.name=='nt' else 'gitleaks')
ALLOWED = set((ROOT/'privacy-allowed.txt').read_text().splitlines())
LOCAL = [s.lower().encode() for s in [getpass.getuser(),socket.gethostname().split('.')[0]]
         if len(s)>=6 and s.lower() not in ('runner','ubuntu','docker','administrator','localhost','github')]
IDENTITY = re.compile(rb'^(?:author|committer|tagger) (.*) <([^<>]+)> \d+ [+-]\d+$', re.M)


def install():
    system=platform.system().lower()
    arch={'arm64':'arm64','aarch64':'arm64','amd64':'x64','x86_64':'x64'}[platform.machine().lower()]
    name='gitleaks_8.30.1_'+system+'_'+arch+('.zip' if system=='windows' else '.tar.gz')
    hashes={line.split()[1]:line.split()[0] for line in (ROOT/'privacy-checksums.txt').read_text().splitlines()}
    CACHE.mkdir(exist_ok=True)
    package=CACHE/name
    if not package.exists():
        url='https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/'+name
        subprocess.run(['curl','--proto','=https','--proto-redir','=https','-fsSL','--max-time','120','--retry','2',url,'-o',str(package)],check=True)
    data=package.read_bytes()
    if digest(data)!=hashes[name]:
        raise SystemExit('Privacy scanner checksum mismatch')
    if name.endswith('.zip'):
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            binary=archive.read(EXE.name)
    else:
        with tarfile.open(fileobj=io.BytesIO(data)) as archive:
            binary=archive.extractfile(EXE.name).read()
    EXE.write_bytes(binary)
    EXE.chmod(0o755)


def hooks():
    import shutil
    if subprocess.run(['git','config','--get','core.hooksPath'],stdout=subprocess.DEVNULL).returncode==0:
        raise SystemExit('Custom hooks path detected. Preserve existing hooks and integrate manually.')
    folder=COMMON/'hooks'
    folder.mkdir(exist_ok=True)
    body='''#!/bin/sh
# IGS privacy hook
set -eu
guard="$(git rev-parse --git-common-dir)/igs-privacy/privacy_guard.py"
exec python3 "$guard" MODE "$@"
'''
    for name in ['pre-commit','commit-msg','pre-push']:
        target=folder/name
        if target.exists() and target.read_text()!=body.replace('MODE',name):
            raise SystemExit('Existing hook preserved: '+name)
    install()
    for name in ['privacy_guard.py','privacy-allowed.txt','privacy-checksums.txt']:
        shutil.copyfile(ROOT/name,CACHE/name)
    for name in ['pre-commit','commit-msg','pre-push']:
        target=folder/name
        target.write_text(body.replace('MODE',name))
        target.chmod(0o755)
    print('Installed local privacy hooks')


def index():
    names={}
    for entry in git('ls-files','--stage','-z').split(b'\0')[:-1]:
        meta,name=entry.split(b'\t',1)
        mode,sha,stage=meta.split()
        if stage!=b'0' or mode==b'160000':
            raise SystemExit('Review unresolved entries or submodules')
        names.setdefault(sha,set()).add(name.decode())
    return names


def scan(mode):
    if not EXE.is_file():
        raise SystemExit('Run npm run privacy:install in this checkout first')
    findings=set()
    files={}
    def check(name,data):
        # Only report the rule and a path identifier. Never print matched data.
        def flag(reason):
            findings.add((reason,digest(name.encode())[:10]))
        encoded=name.encode()
        if PRIVATE.search(name): flag('private filename')
        if LOCATION.search(encoded) or LOCATION.search(data): flag('machine path or LAN address')
        if any(word in encoded.lower() or word in data.lower() for word in LOCAL):
            flag('local username or hostname')
        for literal in list(literals(data))+EMAIL.findall(data)+EMAIL.findall(encoded):
            if literal.lower().endswith(b'@users.noreply.github.com') or literal==b'maintainer@igs.invalid': continue
            if digest(encoded+b'\0'+literal) not in ALLOWED:
                flag('email or credential literal')
        if name.endswith('.env.example') and re.search(rb'(?im)^\s*[\w]*(?:PASSWORD|SECRET|TOKEN)[ \t]*=[ \t]*[^\s#]',data):
            flag('nonempty secret in environment template')
        files[digest(data)]=data

    def metadata(data):
        for user,email in IDENTITY.findall(data):
            if (user,email)!=(b'IGS Inventory',b'maintainer@igs.invalid') and not email.endswith(b'@users.noreply.github.com'):
                findings.add(('unexpected commit identity','metadata'))
        check('metadata',IDENTITY.sub(b'',data))

    if mode=='reports':
        for report in Path('test-results').glob('igs-test-*/report.md'):
            if report.is_symlink() or report.parent.is_symlink():
                raise SystemExit('Unexpected report link')
            check('report.md',report.read_bytes())
    elif mode=='commit-msg':
        message=Path(sys.argv[2]).read_bytes()
        check('message',b'\n'.join(line for line in message.splitlines() if not line.startswith(b'#')))
        for key in ['GIT_AUTHOR_IDENT','GIT_COMMITTER_IDENT']:
            metadata(b'author '+git('var',key))
    elif mode=='pre-commit':
        for name,data in blobs(index()): check(name,data)
    else:
        refs=['--all']
        if mode=='pre-push':
            for line in sys.stdin.buffer:
                local,oid,remote,_=line.split()
                if not oid.strip(b'0'): continue
                check('ref',remote)
                if git('cat-file','-t',oid).strip()==b'tag':
                    metadata(git('cat-file','tag',oid))
                refs.append(git('rev-parse','--verify',oid+b'^{commit}').strip().decode())
        for name,data in blobs(history(refs)): check(name,data)
        for commit in git('rev-list',*refs).splitlines():
            metadata(git('cat-file','commit',commit))
        if mode!='pre-push':
            for names in index().values():
                for name in names:
                    check(name,Path(name).read_bytes())
    # Isolate the scanner from repository config, inline suppression and ignored paths.
    with tempfile.TemporaryDirectory() as tmp:
        for key,data in files.items():
            (Path(tmp)/key).write_bytes(data)
        result=subprocess.run([str(EXE),'dir','--no-banner','--redact','--ignore-gitleaks-allow','.'],
                              cwd=tmp,capture_output=True,
                              env={k:v for k,v in os.environ.items() if not k.startswith('GITLEAKS_')})
        if result.returncode:
            findings.add(('Gitleaks finding or scan failure','redacted'))
    if findings:
        for reason,identifier in sorted(findings)[:20]:
            print('Blocked:',reason,identifier,file=sys.stderr)
        raise SystemExit(1)
    print('Privacy checks passed for',len(files),'unique inputs')


if __name__=='__main__':
    mode=sys.argv[1] if len(sys.argv)>1 else 'check'
    if mode=='install':
        hooks()
    else:
        if mode=='ci': install()
        scan(mode)
