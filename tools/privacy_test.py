"""Exercise the real hooks in a disposable repository with synthetic inputs."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import sys

root=Path(__file__).resolve().parents[1]
common=Path(subprocess.check_output(['git','rev-parse','--git-common-dir'],text=True).strip()).resolve()
with tempfile.TemporaryDirectory() as directory:
    os.chdir(directory)
    def run(*args, blocked=False):
        result=subprocess.run(args,capture_output=True,text=True,stdin=subprocess.DEVNULL)
        if blocked:
            assert result.returncode and 'Blocked:' in result.stderr, 'Expected privacy rejection'
        else:
            result.check_returncode()
        return result
    run('git','init','-q')
    run('git','config','user.name','IGS Inventory')
    run('git','config','user.email','maintainer@igs.invalid')
    cache=Path('.git/igs-privacy')
    cache.mkdir()
    for package in (common/'igs-privacy').glob('gitleaks_*'):
        shutil.copyfile(package,cache/package.name)
    run(sys.executable,str(root/'tools/privacy_guard.py'),'install')
    file=Path('sample.txt')
    file.write_text('ordinary test content')
    run('git','add',str(file))
    run('git','commit','-qm','Initial sample')
    for value in ['/'+'Users/'+'someone/Documents', 'person'+'@example.org',
                  'PASS'+'WORD=sampleValue', 'pass'+'word: "sample-value"',
                  'gh'+'p_'+'aB123xYz9'*4]:
        file.write_text(value)
        run('git','add',str(file))
        file.write_text('ordinary test content')
        result=run('git','commit','-qm','Synthetic probe',blocked=True)
        assert value not in result.stderr
    run('git','add',str(file))
    run('git','commit','--allow-empty','-qm','person'+'@example.org',blocked=True)
    run('git','-c','user.email=person'+'@example.org','commit','--allow-empty','-qm','Private identity',blocked=True)
    Path('token.txt').write_text('sample')
    run('git','add','token.txt')
    run('git','commit','-qm','Private file',blocked=True)
    run('git','commit','--no-verify','-qm','Synthetic bad history')
    run('git','rm','-q','token.txt')
    run('git','commit','-qm','Clean tip')
    run(sys.executable,str(cache/'privacy_guard.py'),'pre-push',blocked=True)
    print('Staged data, identity, credential, private file and history checks passed')
