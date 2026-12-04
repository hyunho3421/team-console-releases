"""Check the Mac release using only public artifacts in a disposable hosted runner."""
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess as sp
import sys
import time
import uuid

assert os.getenv("GITHUB_ACTIONS") == "true" and platform.machine() == "x86_64"
root = Path("/tmp") / ("jp-live-" + str(uuid.uuid4()))
root.mkdir()
os.chdir(root)
for name in ["app", "config", "commands", "project", "roles/agents", "backups", "mail", "codex"]:
    Path(name).mkdir(parents=True)
base = "https://github.com/hyunho3421/team-console-releases/releases"
sp.run(["curl", "-fsSL", "--retry", "3", base + "/download/v0.28.45/JPConsole_0.28.45_universal.app.tar.gz", "-o", "old.tgz"], check=True)
assert hashlib.sha256(Path("old.tgz").read_bytes()).hexdigest() == "4bd9fc8cb8ee5a561de1f377bb04d77eeb3da998ba7e1d418ad9ce617aa1967c"
sp.run(["tar", "-xzf", "old.tgz", "-C", "app"], check=True)
app = (root / "app/JPConsole.app").resolve()
binary = app / "Contents/MacOS/team-console"
old_hash = hashlib.sha256(binary.read_bytes()).hexdigest()
members = [dict(id=str(uuid.uuid4()),name="ct-mac-"+role,role=role,provider="claude",runtime="macos") for role in ("lead","worker")]
tid=str(uuid.uuid4())
Path("config/projects.json").write_text(json.dumps(dict(activeTeamId=tid,teams=[dict(id=tid,name="ct-macos-smoke",dir=str(root/"project"),members=members)])))
Path("config/runtime.json").write_text('{"mode":"macos","selected":"macos","distro":""}')
Path("roles/agents/mac-fixture.md").write_text("---\nname: mac-fixture\ndescription: offline test\n---\nOffline acceptance test.\n")
shim=Path("commands/claude")
shim.write_text("""#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
a=sys.argv[1:]
store=Path(os.environ["CT_CONFIG_DIR"])
if "--version" in a: print("Claude offline fixture")
elif "--help" in a: print("--session-id --mcp-config --resume --settings --json")
elif a[:2]==["auth","status"]: print('{"loggedIn":true}')
elif a[:1]==["agents"]: print(json.dumps([json.loads(f.read_text()) for f in store.glob("row-*")]))
elif "--session-id" in a:
 sid=a[a.index("--session-id")+1]
 row=dict(sessionId=sid,name=a[a.index("-n")+1],pid=os.getpid(),cwd=os.getcwd(),status="idle")
 (store/("row-"+sid)).write_text(json.dumps(row))
 print("TC_FIXTURE_READY",flush=True)
 for line in sys.stdin: print("ACK:"+line.rstrip(),flush=True)
""")
shim.chmod(0o755)
Path("commands/codex").write_text("#!/bin/sh\nexit 1\n")
Path("commands/codex").chmod(0o755)
env = dict(os.environ, CT_CONFIG_DIR=str(root/"config"), CT_TMUX_SOCKET="jp-"+tid, CT_RUNTIME="macos", CT_CLAUDE_DIR=str(root/"roles"), CT_CODEX_AGENT_DIR=str(root/"codex/agents"), CT_AGENT_BACKUP_DIR=str(root/"backups"), TC_MAILBOX_DIR=str(root/"mail"), TC_CODEX_DIR=str(root/"codex"), CODEX_HOME=str(root/"codex"), CLAUDE_CONFIG_DIR=str(root/"roles"), CT_PYTHON=sys.executable, PATH=str(root/"commands")+":"+os.environ["PATH"])
def read(name): return json.loads(Path(name).read_text())
env.update(CT_TEST="macos-persist", CT_TEST_OUT=str(root/"start.json"))
p=sp.run([binary], env=env, timeout=120)
print(read("start.json"),flush=True)
p.check_returncode()
assert read("start.json")["ready"]
rows=[json.loads(f.read_text()) for f in Path("config").glob("row-*")]
assert len(rows)==2
project=read("config/projects.json")
for member in project["teams"][0]["members"]:
    member["lastCwd"]=next(r["cwd"] for r in rows if r["sessionId"]==member["sessionId"])
Path("config/projects.json").write_text(json.dumps(project,ensure_ascii=False,indent=2))
env.update(CT_TEST="macos-update", CT_TEST_OUT=str(root/"updated.json"))
for k,v in env.items():
    if k.startswith(("CT_","TC_")) or k in ("PATH","CLAUDE_CONFIG_DIR","CODEX_HOME"):
        sp.run(["launchctl","setenv",k,v],check=True)
proc=sp.Popen([binary],env=env)
deadline=time.monotonic()+185
while not Path("updated.json").exists() and time.monotonic()<deadline:
    for r in rows: os.kill(r["pid"],0)
    time.sleep(.3)
result=read("updated.json")
print(result,flush=True)
assert result.get("ready") and result["previousOutput"] and result["roundTrip"] and result["sameConfig"]
assert result["beforeVersion"]=="0.28.45" and result["currentVersion"]=="0.28.47"
assert proc.wait(timeout=10)==0 and hashlib.sha256(binary.read_bytes()).hexdigest()!=old_hash
assert list(Path("config/updates/backups").glob("0.28.45-*/projects.json"))
sp.run(["codesign","--verify","--strict","--deep",app],check=True)
