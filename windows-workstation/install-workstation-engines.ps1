$ErrorActionPreference = 'Stop'
$rt = Join-Path $PSScriptRoot 'runtime'
$python = Join-Path $rt 'ml/Scripts/python.exe'
$uv = Join-Path $rt 'uv/uv.exe'
$gpuEnv = Join-Path $rt 'ml-cuda'
$gpu = Join-Path $gpuEnv 'Scripts/python.exe'
$env:UV_CACHE_DIR = Join-Path $rt 'uv-cache'
& $uv pip install --python $python 'pypdf==7.3.0' 'baostock==0.9.4'
if ($LASTEXITCODE) { throw 'Cannot install the ETF report reader and historical quote client.' }
if (!(Test-Path -LiteralPath $gpu)) {
    & $uv venv $gpuEnv --python $python
    if ($LASTEXITCODE) { throw 'Cannot create the CUDA environment.' }
}
Set-Content -Encoding ascii -LiteralPath (Join-Path $gpuEnv 'Lib/site-packages/workstation-dependencies.pth') -Value '../../../ml/Lib/site-packages'
& $uv pip install --python $gpu --no-deps 'https://download-r2.pytorch.org/whl/cu126/torch-2.7.1%2Bcu126-cp312-cp312-win_amd64.whl#sha256=7d897b5ff67e778de4a2a05d4528377003105e29854fd73ecbe965287533f08b'
if ($LASTEXITCODE) { throw 'CUDA wheel installation failed.' }
& $gpu -c "import torch; assert torch.cuda.is_available(); print(torch.cuda.get_device_name(0),torch.ones(1,device='cuda').item())"
if ($LASTEXITCODE) { throw 'CUDA execution check failed.' }

$archive = Join-Path $rt 'postgresql-18.7-3-win64.zip'
$url = 'https://get.enterprisedb.com/postgresql/postgresql-18.7-3-windows-x64-binaries.zip'
$digest = '94467cc84fef454fd38706fe22596065bf3deab6e45e3514e8aeae5111db6523'
if (!(Test-Path -LiteralPath $archive)) {
    $tmp = $archive + '.' + [Guid]::NewGuid().ToString('N') + '.partial'
    try {
        Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing
        if ((Get-FileHash -LiteralPath $tmp -Algorithm SHA256).Hash -ne $digest) { throw 'PostgreSQL download digest mismatch.' }
        [IO.File]::Move($tmp,$archive)
    } finally { if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp } }
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $digest) { throw 'PostgreSQL archive digest mismatch.' }
$extract = @'
import pathlib, shutil, sys, zipfile
archive, dest = map(pathlib.Path,sys.argv[1:])
dest = dest.resolve()
with zipfile.ZipFile(archive) as bundle:
    for item in bundle.infolist():
        parts = pathlib.Path(item.filename).parts
        if item.is_dir() or len(parts)<3 or parts[0]!='pgsql' or parts[1] not in ('bin','lib','share'):
            continue
        target = dest.joinpath(*parts[1:]).resolve()
        if not target.is_relative_to(dest):
            raise ValueError('Unexpected archive path')
        target.parent.mkdir(parents=True,exist_ok=True)
        with bundle.open(item) as source, target.open('wb') as output:
            shutil.copyfileobj(source,output)
'@
$extract | & $python - $archive (Join-Path $rt 'postgresql-18.7')
if ($LASTEXITCODE) { throw 'PostgreSQL extraction failed.' }
& $python (Join-Path $PSScriptRoot 'workstation-postgres.py')
if ($LASTEXITCODE) { throw 'PostgreSQL recovery check failed.' }
