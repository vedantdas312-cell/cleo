import os,hashlib,urllib.request as url,subprocess,tempfile,pathlib
import numpy as np, sys
from kokoro_onnx import Kokoro
P=pathlib.Path
cache=P("/opt/teya-voice")
def asset(name,digest):
    p=cache/name
    def verified(f):
        h=hashlib.sha256()
        with f.open('rb') as r:
            for chunk in iter(lambda:r.read(1048576),b''): h.update(chunk)
        return h.hexdigest()==digest
    if not p.is_file() or not verified(p):
        if sys.argv[1:] != ["--install"]: raise ValueError("voice assets unavailable")
        with tempfile.NamedTemporaryFile(dir=cache,delete=False) as t:
            tmp=P(t.name)
        try:
            url.urlretrieve("https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/"+name,tmp)
            if not verified(tmp): raise ValueError("voice asset mismatch")
            tmp.replace(p)
        finally: tmp.unlink(missing_ok=True)
    return str(p)
model=asset("kokoro-v1.0.int8.onnx","ae315a79b623f244700e4afb9246c46a26066782e049ba174bf3ba433970ee9c")
voices=asset("voices-v1.0.bin","bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d")
if sys.argv[1:] == ["--install"]: sys.exit(0)
TEYA_SPOKEN=sys.stdin.read(421).strip()
if not 4<=len(TEYA_SPOKEN)<=420: raise ValueError("invalid input")
import onnxruntime as rt
opts=rt.SessionOptions()
opts.intra_op_num_threads=1
opts.inter_op_num_threads=1
session=rt.InferenceSession(model,opts,providers=["CPUExecutionProvider"])
audio,rate=Kokoro.from_session(session,voices).create(TEYA_SPOKEN,voice="af_heart",speed=1.0,lang="en-us")
if not (0.25<len(audio)/rate<55 and np.isfinite(audio).all() and np.max(np.abs(audio))>.005): raise ValueError("empty or invalid speech")
out=P("teya-"+os.urandom(8).hex()+".m4a")
ff="/usr/bin/ffmpeg"
try:
    subprocess.run([ff,"-loglevel","error","-nostdin","-f","f32le","-ar",str(rate),"-ac","1","-i","pipe:0","-c:a","aac","-b:a","96k","-n",str(out)],input=audio.astype("<f4").tobytes(),check=True,env={'PATH':'/usr/bin:/bin'})
    subprocess.run([ff,"-loglevel","error","-xerror","-nostdin","-i",str(out),"-f","null","-"],check=True,env={'PATH':'/usr/bin:/bin'})
    if out.stat().st_size<1024: raise ValueError("small output")
except Exception:
    out.unlink(missing_ok=True)
    raise
sys.stdout.buffer.write(out.read_bytes())
